// Finds a checkout's gate. .claude/gate.json in the checkout wins. Without it,
// the harness can hold the gate in gates/<project-id>.json, for a repo that must
// not carry one. "{harness}" in a harness gate is the harness folder.
//   node gate-config.mjs local <dir>   print the gate's "local" files (worktree.sh)

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const gitDirOf = (dir) => resolve(dir, git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));

function canonical(path) {
  let p = resolve(path);
  try { p = realpathSync.native(p); } catch {}
  return process.platform === "win32" ? p.toLowerCase() : p;
}

// The registry id of the project that dir, or its main checkout, belongs to.
function projectId(dir, registry) {
  if (!existsSync(registry)) return null;
  const dirs = [canonical(dir)];
  try { dirs.push(canonical(dirname(gitDirOf(dir)))); } catch {}
  const { projects = [] } = JSON.parse(readFileSync(registry, "utf8"));
  const project = projects.find((p) => (p.checkouts ?? []).some((c) => dirs.includes(canonical(String(c).replace(/^~(?=\/|$)/, homedir())))));
  return project?.id ?? null;
}

/** @returns {{file: string, fromHarness: boolean} | null} */
export function findGate(dir, { harness = HARNESS, registry = join(harness, "projects.json"), id } = {}) {
  const own = join(dir, ".claude", "gate.json");
  if (existsSync(own)) return { file: own, fromHarness: false };
  id ??= projectId(dir, registry);
  const held = id && join(harness, "gates", `${id}.json`);
  return held && existsSync(held) ? { file: held, fromHarness: true } : null;
}

/** findGate plus the parsed file. Throws on a gate that is not valid JSON. */
export function loadGate(dir, options = {}) {
  const gate = findGate(dir, options);
  if (!gate) return null;
  let text = readFileSync(gate.file, "utf8");
  if (gate.fromHarness) text = text.replaceAll("{harness}", (options.harness ?? HARNESS).replaceAll("\\", "/"));
  return { ...gate, config: JSON.parse(text) };
}

// A repo with a harness gate has no ignore entry for the loop state. Put one in
// .git/info/exclude, which is local to this clone and covers all its worktrees.
export function excludeLoopState(dir) {
  try {
    git(dir, "check-ignore", "-q", ".claude/loop/state.json");
    return null;
  } catch {}
  const file = join(gitDirOf(dir), "info", "exclude");
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${existsSync(file) && !/(^|\n)$/.test(readFileSync(file, "utf8")) ? "\n" : ""}.claude/loop/\n`);
  return file;
}

if (process.argv[1] && canonical(process.argv[1]) === canonical(fileURLToPath(import.meta.url)) && process.argv[2] === "local") {
  console.log((loadGate(process.argv[3])?.config.local ?? []).join("\n"));
}
