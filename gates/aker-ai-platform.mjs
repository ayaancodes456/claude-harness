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

function pytest() {
  // No .env, no network and a read-only mount: a test cannot reach the dev stack,
  // production or the worktree. NOI_GOLDEN_DIR is not passed, so golden tests skip.
  run("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,source=${root},target=/repo,readonly`,
    "--workdir", "/repo/backend",
    "--env", "PYTHONDONTWRITEBYTECODE=1",
    "--entrypoint", "python", testImage(),
    "-m", "pytest", "tests/", "-q", "-ra", "-p", "no:warnings", "-p", "no:cacheprovider", "--continue-on-collection-errors",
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
