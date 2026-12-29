// The steps of aker-ai-platform.json. They check the worktree they run in.
//   node aker-ai-platform.mjs <pytest|lint|build>
//   node aker-ai-platform.mjs baseline    only compute the base result (the gate "prepare")
//
// Aker main has failing tests. So pytest passes when no test id fails more often
// in the worktree than in its base commit (merge-base of HEAD and origin/main).
// The base result is cached per base commit in
// ~/.claude/harness-gate/aker-ai-platform (HARNESS_GATE_CACHE moves it).

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// The golden tests read the owner's NOI files from the folder that NOI_GOLDEN_DIR names on
// this machine. With no such folder, they skip.
function golden() {
  const dir = process.env.NOI_GOLDEN_DIR;
  if (dir && statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    return ["--mount", `type=bind,source=${resolve(dir)},target=/golden,readonly`, "--env", "NOI_GOLDEN_DIR=/golden"];
  }
  console.log(`Golden tests skip: ${dir ? `NOI_GOLDEN_DIR (${dir}) is not a folder` : "NOI_GOLDEN_DIR is not set"}.`);
  return [];
}

// The failing test ids of a tree and the shard of each test file: of every shard, or of the given shards again.
function failures(tree, image, goldenArgs, shards = []) {
  // No network, no root .env and read-only mounts: a test cannot reach the dev stack,
  // production, the tree or the golden files.
  const r = spawnSync("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,source=${tree},target=/repo,readonly`,
    ...goldenArgs,
    "--env", "OMP_NUM_THREADS=1",
    "--entrypoint", "sh", image,
    "-c", IN_CONTAINER, "pytest", ...shards.map(String),
  ], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    console.error(`${r.stdout}${r.stderr}`);
    console.error("Error: pytest did not finish, so there is no result to compare.");
    process.exit(1);
  }
  return { failed: failedIds(r.stdout), shards: shardsOf(r.stdout) };
}

function baseFailures(goldenArgs = golden()) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = git("merge-base", "HEAD", "origin/main");
  const dir = process.env.HARNESS_GATE_CACHE || join(homedir(), ".claude", "harness-gate", "aker-ai-platform");
  // A change to how the tests run or compare makes an older result useless.
  const file = join(dir, `${sha}-${createHash("sha1").update(`${COMPARE_VERSION}`).update(IN_CONTAINER).update(goldenArgs.join(" ")).digest("hex").slice(0, 8)}.json`);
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
    const { failed } = failures(tree, testImage(tree), goldenArgs);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify([...failed].sort(), null, 2));
    renameSync(`${file}.${process.pid}`, file);
    return failed;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

function pytest() {
  const goldenArgs = golden();
  const base = baseFailures(goldenArgs);
  const image = testImage(root);
  const { failed: head, shards } = failures(root, image, goldenArgs);
  let added = newIds(base, head);
  let flaky = [];
  if (added.length) {
    // A new failure counts when it comes back. Each shard with one runs again as it ran:
    // the same files in the same order. A failure that passes on the rerun is a flake.
    // With no shard named, the container runs every shard, so a failure with no shard does not run again.
    const again = rerunShards(added, shards);
    if (again.length) {
      console.log(`${added.length} new failing ids in ${again.length} shards. Those shards run again.`);
      ({ added, flaky } = splitFlaky(added, base, shards, failures(root, image, goldenArgs, again).failed));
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
