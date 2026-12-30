// Turns the gate (qa-gate.mjs) on or off for the current session. Run it from
// the folder the work is in: the main checkout or a task worktree.
//   node ~/Projects/claude-harness/gate/until-ready.mjs on "the goal, in the owner's words"
//   node ~/Projects/claude-harness/gate/until-ready.mjs ran <deslop|no-comments> "what it found or changed"
//   node ~/Projects/claude-harness/gate/until-ready.mjs off
//   node ~/Projects/claude-harness/gate/until-ready.mjs status

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { treeFingerprint } from "./fingerprint.mjs";
import { FULL_RUN } from "./full-pass.mjs";
import { HARNESS, excludeLoopState, loadGate } from "./gate-config.mjs";
import { posixShell } from "../run.mjs";

const sid = process.env.CLAUDE_CODE_SESSION_ID;
if (!sid) {
  console.error("No CLAUDE_CODE_SESSION_ID: run this from a Claude Code session.");
  process.exit(2);
}
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const dir = git("rev-parse", "--show-toplevel");
const main = dirname(resolve(dir, git("rev-parse", "--path-format=absolute", "--git-common-dir")));
const loop = join(main, ".claude", "loop");
const file = join(loop, `${sid}.json`);
const deadEnds = join(loop, `${sid}.deadends.md`);
const marker = join(loop, `${sid}.pstack.json`);
const [cmd, ...goal] = process.argv.slice(2);

if (cmd === "on") {
  const gate = loadGate(dir);
  if (!gate) {
    console.error(`No gate for ${dir}: no .claude/gate.json, and no gates/<project-id>.json in the harness or an extras folder. If projects.json lists an extras folder that is not cloned yet ("node ${HARNESS.replaceAll("\\", "/")}/extras.mjs" warns), clone it first. Else draft a gate as the until-ready skill says ("No gate yet").`);
    process.exit(2);
  }
  const { config } = gate;
  if (gate.held) {
    const excluded = excludeLoopState(dir);
    console.log(`Gate held outside the repo: ${gate.file}`);
    if (excluded) console.log(`Added .claude/loop/ to ${excluded} (local only, never committed).`);
  }
  mkdirSync(loop, { recursive: true });
  rmSync(deadEnds, { force: true });
  rmSync(marker, { force: true });
  writeFileSync(file, JSON.stringify({ goal: goal.join(" ") || "(no goal given)", dir, attempts: 0, started: new Date().toISOString() }, null, 2));
  const checks = [...(config.steps || []).filter((s) => !s.full).map((s) => s.run), ...(config.qa ? [config.qa] : [])];
  console.log(`Gate on for this session, checking ${dir}. You can't stop until these pass:`);
  for (const c of checks) console.log(`  ${c}`);
  const later = (config.steps || []).filter((s) => s.full).map((s) => s.name);
  if (later.length) console.log(`Not run at each stop: ${later.join(", ")}. Before the PR goes ready, commit, then run: ${FULL_RUN}`);
  if (config.rules?.length) {
    console.log("Project rules:");
    for (const r of config.rules) console.log(`- ${r}`);
  }
  // Slow work that the first gate run needs. It holds a queue slot, so that run waits for it.
  if (config.prepare) {
    const log = join(loop, `${sid}.prepare.log`);
    const out = openSync(log, "w");
    const queue = join(dirname(fileURLToPath(import.meta.url)), "queue.mjs");
    const { sh, env } = posixShell({ ...process.env, HARNESS_DIR: HARNESS });
    spawn(process.execPath, [queue, "run", "--", sh, "-c", config.prepare], { cwd: dir, env, detached: true, windowsHide: true, stdio: ["ignore", out, out] }).unref();
    console.log(`Started in the background: ${config.prepare}\n  Log: ${log}`);
  }
} else if (cmd === "ran") {
  const [skill, ...note] = goal;
  if (skill !== "deslop" && skill !== "no-comments") {
    console.error('Usage: until-ready.mjs ran <deslop|no-comments> "what it found or changed"');
    process.exit(2);
  }
  if (!note.join(" ").trim()) {
    console.error(`Say what ${skill} found or changed: until-ready.mjs ran ${skill} "<note>"`);
    process.exit(2);
  }
  let marks = {};
  try { marks = JSON.parse(readFileSync(marker, "utf8")); } catch {}
  // Fingerprint the folder the gate watches (set by `on`), not wherever this was run from.
  let watched = dir;
  try { const d = JSON.parse(readFileSync(file, "utf8")).dir; if (d && existsSync(d)) watched = d; } catch {}
  let tree;
  try { tree = treeFingerprint(watched); } catch (e) {
    console.error(`Couldn't fingerprint ${watched}: ${String(e.message).split("\n")[0]}`);
    process.exit(1);
  }
  marks[skill] = { tree, note: note.join(" ").trim(), at: new Date().toISOString() };
  mkdirSync(loop, { recursive: true });
  writeFileSync(marker, JSON.stringify(marks, null, 2));
  console.log(`Recorded ${skill} on the current tree. Changing any file afterwards means running it again and recording it again.`);
} else if (cmd === "off") {
  rmSync(file, { force: true });
  rmSync(deadEnds, { force: true });
  rmSync(marker, { force: true });
  console.log("Gate off for this session.");
} else {
  console.log(existsSync(file) ? readFileSync(file, "utf8") : "Gate off for this session.");
}
