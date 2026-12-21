#!/bin/sh
# registers the hooks: the wrong-folder and chat-size warning (UserPromptSubmit), the
# until-ready gate (Stop) and the push/gh/merge walls (PreToolUse on Bash and PowerShell), adds the deny rules of global/permissions.json
# and each project's protectedPaths to permissions.deny, and sets CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000 in settings.json env when unset. Safe to rerun. Pass --dry-run to only print actions.
set -eu

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

# Always the main checkout, even when run from a task worktree, so the links
# and the hook outlive the worktree.
HERE=$(cd "$(dirname "$0")" && pwd -P)
# Outside git (an unzipped copy) it is just this folder.
if COMMON=$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
  HARNESS=$(cd "$COMMON/.." && pwd -P)
else
  COMMON=
  HARNESS=$HERE
fi
CLAUDE_DIR="$HOME/.claude"

# The skills refer to ~/Projects/claude-harness by name.
if [ "$HARNESS" != "$(cd "$HOME" && pwd -P)/Projects/claude-harness" ]; then
  printf 'warning: this folder is %s, but the skills expect ~/Projects/claude-harness. Move it there and rerun.\n' "$HARNESS"
fi
STATUS=0

say() {
  if [ "$DRY" -eq 1 ]; then printf '[dry-run] %s\n' "$*"; else printf '%s\n' "$*"; fi
}

# How links are made. Where symlinks work (POSIX, or Windows with the symlink
# right) every item is a symlink. Git Bash without that right silently makes a
# deep copy for `ln -s`; nativestrict makes it fail, so the probe tells the truth.
# Then a folder becomes a junction (no special right needed) and a file a copy.
WIN=0
case $(uname -s) in
  MINGW* | MSYS* | CYGWIN*)
    WIN=1
    MSYS=winsymlinks:nativestrict CYGWIN=winsymlinks:nativestrict
    export MSYS CYGWIN
    ;;
esac
SYMLINKS=1
if [ "$WIN" -eq 1 ]; then
  probe=$(mktemp -d)
  : >"$probe/f"
  ln -s "$probe/f" "$probe/l" 2>/dev/null || SYMLINKS=0
  rm -rf "$probe"
fi

# Git Bash prints the same folder as /c/x, /tmp/x or C:/x.
same_path() {
  [ "$1" = "$2" ] && return 0
  [ "$WIN" -eq 1 ] && [ "$(cygpath -m "$1")" = "$(cygpath -m "$2")" ]
}

# "path<TAB>blob" for every committed version of REL (a file, or each file in a folder).
versions() {
  [ -n "$COMMON" ] || return 0
  git -C "$HARNESS" log --all --format= --raw --no-abbrev --no-renames -- "$1" |
    awk -F'\t' '{ split($1, a, " "); print $2 "\t" a[4] }'
}

# is_version FILE REL VERSIONS: FILE equals the harness file REL now or in any commit.
# hash-object --path applies the same line-ending rules as a checkout of REL.
is_version() {
  cmp -s "$1" "$HARNESS/$2" && return 0
  h=$(git -C "$HARNESS" hash-object --path="$2" "$1" 2>/dev/null) || return 1
  printf '%s\n' "$3" | awk -F'\t' -v p="$2" -v h="$h" '$1 == p && $2 == h { f = 1 } END { exit !f }'
}

# harness_copy DEST REL: DEST is a plain copy the harness made (an older install
# without the symlink right). A folder qualifies only when it holds files and
# every one is a version of the matching harness file; anything else is the owner's.
harness_copy() {
  v=$(versions "$2")
  if [ ! -d "$1" ]; then
    is_version "$1" "$2" "$v"
    return
  fi
  [ -z "$(find "$1" ! -type d ! -type f)" ] || return 1
  files=$(cd "$1" && find . -type f | sed 's#^\./##')
  [ -n "$files" ] || return 1
  printf '%s\n' "$files" | while IFS= read -r f; do
    is_version "$1/$f" "$2/$f" "$v" || exit 1
  done
}

# link TARGET DEST REPLACE_REAL_FILE_POLICY(refuse|warn)
link() {
  target=$1 dest=$2 policy=$3
  rel=${target#"$HARNESS"/}
  if [ "$SYMLINKS" -eq 1 ]; then how=linked
  elif [ -d "$target" ]; then how=junction
  else how=copied
  fi
  if [ -L "$dest" ]; then
    if same_path "$(readlink "$dest")" "$target"; then
      printf 'already linked %s -> %s\n' "$dest" "$target"
      return
    fi
    # A link to something else that still exists belongs to the owner.
    [ -e "$dest" ] && { owned "$dest" "$policy"; return; }
  elif [ -e "$dest" ]; then
    if [ "$how" = copied ] && [ -f "$dest" ] && cmp -s "$dest" "$target"; then
      printf 'already copied %s from %s\n' "$dest" "$target"
      return
    fi
    harness_copy "$dest" "$rel" || { owned "$dest" "$policy"; return; }
    say "replacing $dest, an older copy of $target"
  fi
  case $how in
    linked) say "linked $dest -> $target" ;;
    junction) say "junction $dest -> $target" ;;
    copied) say "copied $dest from $target: rerun install.sh after a harness update, or turn on Developer Mode for real links" ;;
  esac
  [ "$DRY" -eq 0 ] || return 0
  mkdir -p "$(dirname "$dest")"
  if [ -L "$dest" ] || [ -e "$dest" ]; then rm -rf "$dest"; fi
  case $how in
    linked) ln -sfn "$target" "$dest" ;;
    junction) node -e 'require("node:fs").symlinkSync(process.argv[1], process.argv[2], "junction")' "$target" "$dest" ;;
    copied) cp "$target" "$dest" ;;
  esac
}

# A real file, or a link to something else, belongs to the owner: never touched.
owned() {
  if [ "$2" = refuse ]; then
    printf 'refusing: %s already exists, move it away first\n' "$1"
    STATUS=1
  else
    printf 'warning: %s already exists, left untouched\n' "$1"
  fi
}

link "$HARNESS/skills/cos" "$CLAUDE_DIR/skills/cos" refuse
link "$HARNESS/skills/wiki" "$CLAUDE_DIR/skills/wiki" refuse
link "$HARNESS/skills/until-ready" "$CLAUDE_DIR/skills/until-ready" refuse
link "$HARNESS/skills/security-audit" "$CLAUDE_DIR/skills/security-audit" refuse
link "$HARNESS/skills/scope-review" "$CLAUDE_DIR/skills/scope-review" refuse
link "$HARNESS/skills/acme-verify" "$CLAUDE_DIR/skills/acme-verify" refuse
# Vendored emilkowalski/skills (MIT): one link per skill folder.
for d in "$HARNESS"/skills/vendor/emilkowalski/*/; do
  [ -f "${d}SKILL.md" ] || continue
  n=$(basename "$d")
  link "$HARNESS/skills/vendor/emilkowalski/$n" "$CLAUDE_DIR/skills/$n" refuse
done
link "$HARNESS/agents/history-reader.md" "$CLAUDE_DIR/agents/history-reader.md" refuse
link "$HARNESS/agents/test-runner.md" "$CLAUDE_DIR/agents/test-runner.md" refuse
link "$HARNESS/agents/reader.md" "$CLAUDE_DIR/agents/reader.md" refuse
link "$HARNESS/global/CLAUDE.md" "$CLAUDE_DIR/CLAUDE.md" warn
link "$HARNESS/global/pstack-models.md" "$CLAUDE_DIR/pstack-models.md" warn

# Keep settings.json as it was before the first install, once. Later runs
# never overwrite that copy. A file that already has the cos hook is not from
# before the install (the first install made it), so it is not kept.
BACKUP="$CLAUDE_DIR/settings.json.before-harness"
if [ "$DRY" -eq 0 ] && [ -f "$CLAUDE_DIR/settings.json" ] && [ ! -e "$BACKUP" ] &&
  ! grep -q 'cos\.mjs\\" hook' "$CLAUDE_DIR/settings.json"; then
  cp "$CLAUDE_DIR/settings.json" "$BACKUP"
fi

# Your own files (projects.json, wiki/, ledger.md, reports/) are made when missing.
if [ "$DRY" -eq 1 ]; then
  say "would create any of projects.json, ledger.md, wiki/ and reports/ that are missing"
else
  node "$HERE/cos.mjs" init --harness "$HARNESS" || STATUS=1
fi

node --input-type=module - "$HARNESS" "$CLAUDE_DIR/settings.json" "$DRY" "$HERE" <<'EOF' || STATUS=1
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [harness, file, dry, here] = process.argv.slice(2);

// One row per hook. `ours` recognises an older copy of the same hook (another
// folder) so a rerun replaces it instead of adding a second one.
const HOOKS = [
  { event: 'UserPromptSubmit', command: `node "${harness}/cos.mjs" hook`, timeout: 5, ours: /cos\.mjs"? hook$/ },
  { event: 'Stop', command: `node "${harness}/gate/qa-gate.mjs"`, timeout: 1800, ours: /gate\/qa-gate\.mjs"?$/ },
  { event: 'PreToolUse', matcher: 'Bash|PowerShell', command: `node "${harness}/walls.mjs"`, timeout: 45, ours: /\/walls\.mjs"?$/ },
];

// Settings env values set only when the owner has not set them. A fresh desktop chat already holds 85k-123k tokens,
// so a 150k window compacted after ~50k of real work. 300k leaves room for the size warning in `cos.mjs hook`
// (80k of growth) to fire first; compaction is the fallback (the setting accepts 100000 to 1000000).
const ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' };
// Values an earlier install.sh wrote; a rerun upgrades these but never touches a value the owner chose.
const OLD_ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000' };

const fail = (msg) => {
  console.error(`install.sh: ${msg}. Nothing was written to ${file}.`);
  process.exit(1);
};
const readJson = (f, what) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    return fail(`${what} (${f}) is not valid JSON: ${e.message}`);
  }
};

// The deny rules: global/permissions.json (from this copy of the harness, a task worktree included) plus each
// project's protectedPaths (from the live projects.json). Computed before any write,
// so a bad file stops the install with nothing changed.
const { denyRules } = await import(pathToFileURL(path.join(here, 'permissions.mjs')).href);
const registryFile = path.join(harness, 'projects.json');
let DENY;
try {
  DENY = denyRules(readJson(path.join(here, 'global', 'permissions.json'), 'permissions.json'), fs.existsSync(registryFile) ? readJson(registryFile, 'projects.json') : null);
} catch (e) {
  fail(e.message);
}

const exists = fs.existsSync(file);
const settings = exists ? readJson(file, 'settings.json') : {};
if (settings.permissions?.deny !== undefined && !Array.isArray(settings.permissions.deny)) fail(`permissions.deny in ${file} is not a list`);
settings.hooks ??= {};
const todo = HOOKS.filter((h) => {
  const groups = settings.hooks[h.event] ?? [];
  const all = groups.flatMap((g) => g.hooks ?? []);
  const current = groups.some((g) => g.matcher === h.matcher && (g.hooks ?? []).some((x) => x.command === h.command)) && !all.some((x) => h.ours.test(x.command ?? '') && x.command !== h.command);
  if (current) console.log(`already hook ${h.command} in ${file}`);
  return !current;
});

const envTodo = Object.entries(ENV).filter(([k]) => {
  const have = settings.env?.[k];
  if (have !== undefined && String(have) !== OLD_ENV[k]) console.log(`already env ${k}=${have} in ${file}`);
  return have === undefined || String(have) === OLD_ENV[k];
});

const have = new Set(settings.permissions?.deny ?? []);
const denyTodo = DENY.filter((r) => !have.has(r));
if (DENY.length > denyTodo.length) console.log(`already deny rules (${DENY.length - denyTodo.length}) in ${file}`);

if (!todo.length && !envTodo.length && !denyTodo.length) {
  // nothing to write
} else if (dry === '1') {
  for (const r of denyTodo) console.log(`[dry-run] added deny rule ${r} to ${file}`);
  for (const h of todo) console.log(`[dry-run] added hook ${h.command} to ${file}`);
  for (const [k, v] of envTodo) console.log(`[dry-run] set env ${k}=${v} in ${file}`);
} else {
  if (exists) fs.copyFileSync(file, `${file}.bak`);
  for (const [k, v] of envTodo) {
    settings.env = { ...settings.env, [k]: v };
    console.log(`set env ${k}=${v} in ${file}`);
  }
  for (const h of todo) {
    const groups = settings.hooks[h.event] ?? [];
    for (const g of groups) g.hooks = (g.hooks ?? []).filter((x) => !h.ours.test(x.command ?? ''));
    settings.hooks[h.event] = groups.filter((g) => g.hooks.length);
    settings.hooks[h.event].push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command: h.command, timeout: h.timeout }] });
    console.log(`added hook ${h.command} to ${file}`);
  }
  if (denyTodo.length) {
    settings.permissions = { ...settings.permissions, deny: [...(settings.permissions?.deny ?? []), ...denyTodo] };
    for (const r of denyTodo) console.log(`added deny rule ${r} to ${file}`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
}
EOF

exit "$STATUS"
