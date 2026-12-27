// The steps of aker-ai-platform.json. They check the worktree they run in.
//   node aker-ai-platform.mjs <pytest|lint|build>

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "../run.mjs";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r;
}

// The runtime stage of this worktree's Dockerfile holds its locked packages and
// no code. pytest is added at the version the repo pins. Docker caches both.
function testImage() {
  const pin = readFileSync(join(root, "backend", "requirements-dev.in"), "utf8").match(/^pytest==[\d.]+/m)?.[0];
  if (!pin) throw new Error("backend/requirements-dev.in has no pytest== line");
  const dockerfile = `${readFileSync(join(root, "docker", "python-services.Dockerfile"), "utf8")}
FROM backend_runtime AS harness_pytest
RUN pip install "${pin}"
`;
  const built = run("docker", ["build", "-q", "--target", "harness_pytest", "-f", "-", "."], { input: dockerfile, stdio: ["pipe", "pipe", "inherit"], encoding: "utf8" });
  return built.stdout.trim();
}

// The suite takes longer than the Stop hook allows as one process. Each shard is
// a plain pytest over its own test files. (pytest-xdist cannot run this suite:
// some test ids hold a timestamp.) Some files fail only next to other files, so
// a file that fails in a shard runs again alone and that result counts.
// The container works on a copy of the worktree.
const SHARDS = 8;
const PYTEST = "python -m pytest -q -rfEs -p no:warnings -p no:cacheprovider --continue-on-collection-errors";
const IN_CONTAINER = `
mkdir /w /tmp/shards /tmp/alone
tar -C /repo --exclude=node_modules --exclude=.next --exclude=./.git --exclude=./.env -cf - . | tar -C /w -xf - || exit 2
cd /w/backend || exit 2
find tests -name 'test_*.py' | sort > /tmp/files
for i in $(seq 0 ${SHARDS - 1}); do
  ${PYTEST} $(awk "NR % ${SHARDS} == $i" /tmp/files) > /tmp/shards/$i.log 2>&1 &
  echo $! > /tmp/shards/$i.pid
done
status=0
failures=0
for i in $(seq 0 ${SHARDS - 1}); do
  wait $(cat /tmp/shards/$i.pid)
  code=$?
  [ $code -eq 1 ] && failures=1
  [ $code -gt 1 ] && { status=1; echo "Error: shard $i ended with exit $code"; tail -n 40 /tmp/shards/$i.log; }
done
grep -h 'NOI_GOLDEN' /tmp/shards/*.log
grep -hE '^(FAILED|ERROR) tests/' /tmp/shards/*.log | sed -E 's/^[A-Z]+ ([^: ]+).*/\\1/' | sort -u > /tmp/failed
[ $failures -eq 1 ] && [ ! -s /tmp/failed ] && { status=1; echo "Error: a shard failed and named no test file"; tail -n 40 /tmp/shards/*.log; }
if [ -s /tmp/failed ]; then
  echo "$(wc -l < /tmp/failed) test files had a failure in a shard. Each one runs again alone."
  xargs -P ${SHARDS} -I{} sh -c '${PYTEST} {} > /tmp/alone/$(basename {}).log 2>&1' < /tmp/failed || status=1
  grep -hE '^(FAILED|ERROR) tests/' /tmp/alone/*.log
fi
[ $status -eq 0 ] && grep -hE ' in [0-9.]+s' /tmp/shards/*.log
exit $status
`;

function pytest() {
  // No network, no root .env and a read-only mount: a test cannot reach the dev stack,
  // production or the worktree. NOI_GOLDEN_DIR is not passed, so golden tests skip.
  run("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,source=${root},target=/repo,readonly`,
    "--env", "OMP_NUM_THREADS=1",
    "--entrypoint", "sh", testImage(),
    "-c", IN_CONTAINER,
  ]);
}

function pnpm(script) {
  const cwd = join(root, "frontend");
  const env = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
  run("corepack", ["pnpm", "install", "--frozen-lockfile"], { cwd, env: { ...env, CI: "true" } });
  run("corepack", ["pnpm", script], { cwd, env });
}

const steps = { pytest, lint: () => pnpm("lint"), build: () => pnpm("build") };
const step = steps[process.argv[2]];
if (!step) {
  console.error("usage: aker-ai-platform.mjs <pytest|lint|build>");
  process.exit(2);
}
step();
