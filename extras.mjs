// Extras folders add your private skills, gates and profiles to the harness, so the
// harness repo itself holds only generic files. projects.json lists them:
//   "extras": ["~/Projects/my-extras"]
// An extras folder has the harness layout: skills/<name>/, gates/<project-id>.json,
// profiles/<project-id>.md. A listed folder that does not exist is skipped.
//   node extras.mjs [projects.json]   print each extras folder that exists, one per line (install.sh)

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canon } from "./ready.mjs";

/** The extras folders of a registry that exist, as absolute paths. A relative path is relative to the registry's folder. */
export function extraFolders(registry) {
  if (!existsSync(registry)) return [];
  const { extras = [] } = JSON.parse(readFileSync(registry, "utf8"));
  return extras.map((p) => resolve(dirname(registry), String(p).replace(/^~(?=[\\/]|$)/, homedir()))).filter((p) => existsSync(p));
}

if (process.argv[1] && canon(process.argv[1]) === canon(fileURLToPath(import.meta.url))) {
  const registry = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), "projects.json");
  for (const p of extraFolders(registry)) console.log(p.replaceAll("\\", "/"));
}
