// The record of a full gate pass: one file per head commit sha. `qa-gate.mjs full` writes it. walls.mjs and pr-check
// read it for a project whose gate has a step with "full": true.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGate } from "./gate-config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export const FULL_RUN = `node "${join(HERE, "qa-gate.mjs").replaceAll("\\", "/")}" full`;

export const fullPassFile = (sha) => join(process.env.HARNESS_FULL_PASS_DIR || join(homedir(), ".claude", "harness-gate", "full-pass"), sha.toLowerCase());

export const hasFullPass = (sha) => /^[0-9a-f]{40}$/i.test(sha ?? "") && existsSync(fullPassFile(sha));

const hasFullStep = (config) => (config?.steps ?? []).some((s) => s.full);

function checkoutOf(dir) {
  while (!existsSync(join(dir, ".git")) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

function ownFull(folder) {
  const file = join(folder, ".claude", "gate.json");
  return existsSync(file) && hasFullStep(JSON.parse(readFileSync(file, "utf8")));
}

// The gate held for the project (in the harness or an extras folder), or the gate a listed checkout keeps
// itself: pr-check has no folder to read.
const projectFull = (p) => hasFullStep(loadGate(HERE, { id: p.id, skipOwn: true })?.config) || (p.checkouts ?? []).some((c) => ownFull(String(c).replace(/^~(?=\/|$)/, homedir())));

export const anyFullGate = (projects) => projects.some(projectFull);

/** Whether a PR of `repo`, worked on in `cwd`, needs a full pass. Throws on a gate file that can't be read. */
export function needsFullPass(projects, repo, cwd = null) {
  if (cwd && [cwd, checkoutOf(cwd)].some(ownFull)) return true;
  const want = String(repo ?? "").toLowerCase();
  return projects.some((p) => (p.repos ?? []).some((r) => String(r).toLowerCase() === want) && projectFull(p));
}
