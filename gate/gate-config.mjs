// Finds a checkout's gate. .claude/gate.json in the checkout wins. Without it,
// the harness can hold the gate in gates/<project-id>.json, for a repo that must
// not carry one. An extras folder (extras.mjs) can hold it the same way; the harness
// copy wins over an extras copy with the same id. In a held gate, "{harness}" is the
// harness folder and "{here}" is the gate's folder.
//   node gate-config.mjs local <dir>   print the gate's "local" files (worktree.sh)

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extraFolders } from "../extras.mjs";
import { canon, expandHome, projectForFolder } from "../ready.mjs";

export const HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const gitDirOf = (dir) => resolve(dir, git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));

// The registry id of the project that dir, or its main checkout, belongs to. walls.mjs matches a folder the same way.
function projectId(dir, registry) {
  if (!existsSync(registry)) return null;
  const dirs = [dir];
  try { dirs.push(dirname(gitDirOf(dir))); } catch {}
  const { projects = [] } = JSON.parse(readFileSync(registry, "utf8"));
  const listed = projects.map((p) => ({ ...p, checkouts: (p.checkouts ?? []).map(expandHome) }));
  return dirs.map((d) => projectForFolder(listed, d)).find(Boolean)?.id ?? null;
}

/** @returns {{file: string, held: boolean} | null} */
export function findGate(dir, { harness = HARNESS, registry = join(harness, "projects.json"), id, skipOwn = false } = {}) {
  const own = join(dir, ".claude", "gate.json");
  if (!skipOwn && existsSync(own)) return { file: own, held: false };
  id ??= projectId(dir, registry);
  if (!id) return null;
  const held = [harness, ...extraFolders(registry)].map((root) => join(root, "gates", `${id}.json`)).find((f) => existsSync(f));
  return held ? { file: held, held: true } : null;
}

/** findGate plus the parsed file. Throws on a gate that is not valid JSON. */
export function loadGate(dir, options = {}) {
  const gate = findGate(dir, options);
  if (!gate) return null;
  let text = readFileSync(gate.file, "utf8");
  const slash = (p) => p.replaceAll("\\", "/");
  if (gate.held) text = text.replaceAll("{harness}", slash(options.harness ?? HARNESS)).replaceAll("{here}", slash(dirname(gate.file)));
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

if (process.argv[1] && canon(process.argv[1]) === canon(fileURLToPath(import.meta.url)) && process.argv[2] === "local") {
  console.log((loadGate(process.argv[3])?.config.local ?? []).join("\n"));
}
