// Extras folders hold your private skills and gates outside the harness repo, so the
// harness repo itself holds only generic files. projects.json lists them:
//   "extras": ["~/Projects/my-extras"]
// install.sh links each extras folder's skills/<name>/. The gate finds gates/<project-id>.json
// there (gate/gate-config.mjs), and the cos skill reads profiles/<project-id>.md there.
// A listed folder that does not exist is skipped with a warning from the command below.
//   node extras.mjs [projects.json]   print each extras folder that exists, one per line (install.sh, cos)

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canon, expandHome } from "./ready.mjs";

/** The extras folders of a registry that exist, as absolute paths. A relative path is relative to the registry's folder. */
/** Every folder projects.json lists in "extras", absolute, whether or not it exists. */
export function listedExtras(registry) {
  if (!existsSync(registry)) return [];
  const { extras = [] } = JSON.parse(readFileSync(registry, "utf8"));
  if (!Array.isArray(extras) || !extras.every((p) => typeof p === "string")) throw new Error(`${registry}: "extras" must be a list of folders`);
  return extras.map((p) => resolve(dirname(registry), expandHome(p)));
}

/** The listed extras folders that exist. */
export const extraFolders = (registry) => listedExtras(registry).filter((p) => existsSync(p));

if (process.argv[1] && canon(process.argv[1]) === canon(fileURLToPath(import.meta.url))) {
  const registry = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), "projects.json");
  for (const p of listedExtras(registry)) {
    if (existsSync(p)) console.log(p.replaceAll("\\", "/"));
    else console.error(`warning: extras folder ${p} is missing, so its skills and gates are skipped. Clone it there to use them.`);
  }
}
