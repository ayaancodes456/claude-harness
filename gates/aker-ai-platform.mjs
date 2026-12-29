// The steps of aker-ai-platform.json. They check the worktree they run in.
//   node aker-ai-platform.mjs <pytest|lint|build>
//   node aker-ai-platform.mjs baseline    only compute the base result (the gate "prepare")
//
// Aker main has failing tests. So pytest passes when no test id fails more often
// in the worktree than in its base commit (merge-base of HEAD and origin/main).
// The golden tests run in their own container. A golden test that skips, errors,
// xfails or xpasses fails the step. The base result is cached per base commit in
// ~/.claude/harness-gate/aker-ai-platform (HARNESS_GATE_CACHE moves it).

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "../run.mjs";
import { COMPARE_VERSION, failedIds, newIds, report, rerunShards, shardsOf, splitFlaky } from "./pytest-compare.mjs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r;
}

const IN_CONTAINER = readFileSync(new URL("./aker-ai-platform-pytest.sh", import.meta.url), "utf8");

// The runtime stage of this worktree's Dockerfile holds its locked packages and
// no code. pytest is added at the version the repo pins. Docker caches both.
function testImage(tree) {
  const pin = readFileSync(join(tree, "backend", "requirements-dev.in"), "utf8").match(/^pytest==[\d.]+/m)?.[0];
  if (!pin) throw new Error("backend/requirements-dev.in has no pytest== line");
  const dockerfile = `${readFileSync(join(tree, "docker", "python-services.Dockerfile"), "utf8")}
FROM backend_runtime AS harness_pytest
RUN pip install "${pin}"
`;
  const built = run("docker", ["build", "-q", "--target", "harness_pytest", "-f", "-", "."], { cwd: tree, input: dockerfile, stdio: ["pipe", "pipe", "inherit"], encoding: "utf8" });
  return built.stdout.trim();
}

// A process that started before `setx` does not have the variable. The registry has it.
function userVariable(name) {
  if (process.platform !== "win32") return undefined;
  const r = spawnSync("reg", ["query", "HKCU\\Environment", "/v", name], { encoding: "utf8" });
  const [, type, value] = r.stdout?.match(new RegExp(`${name}\\s+(REG_\\w+)\\s+(.*?)\\r?$`, "m")) ?? [];
  if (type !== "REG_EXPAND_SZ") return value;
  return value.replace(/%([^%]+)%/g, (all, key) => process.env[key] ?? all);
}

// The folder of the owner's NOI files. Without it the step fails: the golden tests never skip.
function goldenFolder() {
  const dir = process.env.NOI_GOLDEN_DIR || userVariable("NOI_GOLDEN_DIR");
  let problem;
  if (!dir) problem = "is not set";
  else if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) problem = `(${dir}) is not a folder`;
  else if (!readdirSync(dir, { recursive: true, withFileTypes: true }).some((e) => e.isFile())) problem = `(${dir}) is a folder with no files`;
  else return resolve(dir);
  console.error(`Error: the golden tests cannot run: NOI_GOLDEN_DIR ${problem}. Run: setx NOI_GOLDEN_DIR "%USERPROFILE%\\Desktop\\aker-work\\noi-variance\\inputs"`);
  process.exit(1);
}

// No network, no root .env and read-only mounts: a test cannot reach the dev stack,
// production, the tree or the golden files.
function inContainer(tree, image, options, args) {
  const r = spawnSync("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,source=${tree},target=/repo,readonly`,
    ...options,
    "--env", "OMP_NUM_THREADS=1",
    "--entrypoint", "sh", image,
    "-c", IN_CONTAINER, "pytest", ...args,
  ], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.error) throw r.error;
  return r;
}

function unfinished(output) {
  console.error(output);
  console.error("Error: pytest did not finish, so there is no result to compare.");
  process.exit(1);
}

// Only this run mounts the golden files. Its output can quote them, so the gate never prints it.
function goldenRun(tree, image, golden) {
  const r = inContainer(tree, image, ["--mount", `type=bind,source=${golden},target=/golden,readonly`, "--env", "NOI_GOLDEN_DIR=/golden"], ["golden"]);
  if (r.status !== 0) unfinished(`${r.stderr}The golden tests ended with exit ${r.status}.`);
  const count = (word) => Number(r.stdout.match(new RegExp(`^golden (\\d+) ${word}`, "m"))?.[1] ?? 0);
  const errors = failedIds(r.stdout.split("\n").filter((line) => line.startsWith("ERROR ")).join("\n")).size;
  return { failed: failedIds(r.stdout), errors, passed: count("passed"), skipped: count("skipped"), xfailed: count("xfailed"), xpassed: count("xpassed") };
}

// The failures of the other tests and the shard of each test file: of every shard, or of the given shards again.
function shardRun(tree, image, shards = []) {
  const r = inContainer(tree, image, [], shards.map(String));
  if (r.status !== 0) unfinished(`${r.stdout}${r.stderr}`);
  return { failed: failedIds(r.stdout), shards: shardsOf(r.stdout) };
}

function baseFailures(golden = goldenFolder()) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = git("merge-base", "HEAD", "origin/main");
  const dir = process.env.HARNESS_GATE_CACHE || join(homedir(), ".claude", "harness-gate", "aker-ai-platform");
  // A change to how the tests run or compare makes an older result useless.
  const key = createHash("sha1").update(`${COMPARE_VERSION}\n${IN_CONTAINER}\n${golden}`).digest("hex").slice(0, 8);
  const file = join(dir, `${sha}-${key}.json`);
  try {
    return new Map(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
  }
  console.log(`No result for base ${sha.slice(0, 9)} yet. Running its tests once.`);
  const tree = mkdtempSync(join(tmpdir(), "aker-base-"));
  try {
    git("archive", "--format=tar", "-o", join(tree, "base.tar"), sha);
    // Relative names: GNU tar reads "C:..." as a remote host.
    execFileSync("tar", ["-xf", "base.tar"], { cwd: tree });
    rmSync(join(tree, "base.tar"));
    const image = testImage(tree);
    const failed = new Map([...goldenRun(tree, image, golden).failed, ...shardRun(tree, image).failed]);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify([...failed].sort(), null, 2));
    renameSync(`${file}.${process.pid}`, file);
    return failed;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

function pytest() {
  const golden = goldenFolder();
  const base = baseFailures(golden);
  const image = testImage(root);
  const gold = goldenRun(root, image, golden);
  console.log(`Golden tests: ${gold.passed} passed, ${gold.skipped} skipped, ${gold.xfailed} xfailed, ${gold.xpassed} xpassed, ${gold.failed.size} failing ids, ${gold.errors} with errors.`);
  // A golden test that errors, as one whose file is not in the folder, fails the step also when the base has it.
  if (gold.skipped || gold.xfailed || gold.xpassed || gold.errors || !gold.passed) {
    for (const id of gold.failed.keys()) console.log(`FAILED ${id}`);
    console.error("Error: a golden test must not skip, xfail, xpass or error, and at least one must pass. Look at NOI_GOLDEN_DIR.");
    process.exit(1);
  }
  const rest = shardRun(root, image);
  const head = new Map([...gold.failed, ...rest.failed]);
  let added = newIds(base, head);
  let flaky = [];
  if (added.length) {
    // A new failure counts when it comes back. Each shard with one runs again as it ran:
    // the same files in the same order. A failure that passes on the rerun is a flake.
    // With no shard named, the container runs every shard, so a failure with no shard does not run again.
    const again = rerunShards(added, rest.shards);
    if (again.length) {
      console.log(`${added.length} new failing ids in ${again.length} shards. Those shards run again.`);
      ({ added, flaky } = splitFlaky(added, base, rest.shards, shardRun(root, image, again).failed));
    }
  }
  console.log(report(base, head, added, flaky));
  if (added.length) process.exit(1);
}

function pnpm(script) {
  const cwd = join(root, "frontend");
  const env = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
  run("corepack", ["pnpm", "install", "--frozen-lockfile"], { cwd, env: { ...env, CI: "true" } });
  run("corepack", ["pnpm", script], { cwd, env });
}

const steps = { pytest, baseline: baseFailures, lint: () => pnpm("lint"), build: () => pnpm("build") };
const step = steps[process.argv[2]];
if (!step) {
  console.error("usage: aker-ai-platform.mjs <pytest|lint|build|baseline>");
  process.exit(2);
}
step();
