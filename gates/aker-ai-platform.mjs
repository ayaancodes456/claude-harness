// The steps of aker-ai-platform.json. They check the worktree they run in.
//   node aker-ai-platform.mjs <pytest|lint|build>
//   node aker-ai-platform.mjs baseline    only compute the base result (the gate "prepare")
//
// Aker main has failing tests. So pytest passes when the worktree has no failing
// test id that its base commit (merge-base of HEAD and origin/main) does not
// have. The base result is cached per base commit in
// ~/.claude/harness-gate/aker-ai-platform (HARNESS_GATE_CACHE moves it).

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "../run.mjs";
import { failedIds, fileOf, newIds, report } from "./pytest-compare.mjs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r;
}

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

// The suite takes longer than the Stop hook allows as one process. Each shard is
// a plain pytest over its own test files. (pytest-xdist cannot run this suite:
// some test ids hold a timestamp.) With test files as arguments, each file runs
// alone instead. The container works on a copy of the tree.
const SHARDS = 8;
const PYTEST = "python -m pytest -q -rfEs -p no:warnings -p no:cacheprovider --continue-on-collection-errors";
const IN_CONTAINER = `
mkdir /w /tmp/logs
tar -C /repo --exclude=node_modules --exclude='.next*' --exclude=./.git --exclude=./.env -cf - . | tar -C /w -xf - || exit 2
cd /w/backend || exit 2
if [ $# -eq 0 ]; then
  find tests -name 'test_*.py' | sort > /tmp/files
  for i in $(seq 0 ${SHARDS - 1}); do
    ${PYTEST} $(awk "NR % ${SHARDS} == $i" /tmp/files) > /tmp/logs/$i.log 2>&1 &
    echo $! > /tmp/logs/$i.pid
  done
  status=0
  for i in $(seq 0 ${SHARDS - 1}); do
    wait $(cat /tmp/logs/$i.pid)
    code=$?
    [ $code -gt 1 ] && { status=2; echo "Error: shard $i ended with exit $code"; tail -n 30 /tmp/logs/$i.log; }
    [ $code -eq 1 ] && ! grep -qE '^(FAILED|ERROR) tests/' /tmp/logs/$i.log && { status=2; echo "Error: shard $i failed and named no test"; tail -n 30 /tmp/logs/$i.log; }
  done
else
  printf '%s\\n' "$@" | xargs -P ${SHARDS} -I{} sh -c '${PYTEST} "$1" > /tmp/logs/$(basename "$1").log 2>&1; [ $? -le 1 ] || { echo "Error: $1 did not run"; tail -n 30 /tmp/logs/$(basename "$1").log; exit 1; }' _ {}
  status=$?
fi
grep -h 'NOI_GOLDEN' /tmp/logs/*.log
grep -hE '^(FAILED|ERROR) tests/' /tmp/logs/*.log
exit $status
`;

// The failing test ids of a tree: of the whole suite, or of the given files, each alone.
function failures(tree, image, files = []) {
  // No network, no root .env and a read-only mount: a test cannot reach the dev stack,
  // production or the tree. NOI_GOLDEN_DIR is not passed, so golden tests skip.
  const r = spawnSync("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,source=${tree},target=/repo,readonly`,
    "--env", "OMP_NUM_THREADS=1",
    "--entrypoint", "sh", image,
    "-c", IN_CONTAINER, "pytest", ...files,
  ], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    console.error(`${r.stdout}${r.stderr}`);
    console.error("Error: pytest did not finish, so there is no result to compare.");
    process.exit(1);
  }
  const golden = r.stdout.split("\n").find((line) => line.includes("NOI_GOLDEN"));
  if (golden) console.log(golden);
  return failedIds(r.stdout);
}

function baseFailures() {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = git("merge-base", "HEAD", "origin/main");
  const dir = process.env.HARNESS_GATE_CACHE || join(homedir(), ".claude", "harness-gate", "aker-ai-platform");
  // A change to how the tests run makes an older result useless.
  const file = join(dir, `${sha}-${createHash("sha1").update(IN_CONTAINER).digest("hex").slice(0, 8)}.json`);
  try {
    return new Set(JSON.parse(readFileSync(file, "utf8")));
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
    const failed = failures(tree, testImage(tree));
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify([...failed].sort(), null, 2));
    renameSync(`${file}.${process.pid}`, file);
    return failed;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

function pytest() {
  const base = baseFailures();
  const image = testImage(root);
  const head = failures(root, image);
  let added = newIds(base, head);
  if (added.length) {
    // Some tests fail only next to other files. A new failure counts when its
    // file also fails alone.
    const files = [...new Set(added.map(fileOf))];
    console.log(`${added.length} new failing ids in ${files.length} files. Each file runs again alone.`);
    const alone = failures(root, image, files);
    for (const id of added) if (!alone.has(id)) head.delete(id);
    added = newIds(base, head);
  }
  console.log(report(base, head, added));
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
