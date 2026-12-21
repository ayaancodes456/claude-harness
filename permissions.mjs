// Deny rules that install.sh merges into ~/.claude/settings.json `permissions.deny`.
// A leaf module: pure functions, no I/O. The rules come from global/permissions.json
// (the same for every owner) and each project's `protectedPaths` in projects.json.

/** @param {unknown} value @param {string} where @returns {string[]} */
export function parseProtectedPaths(value, where = 'protectedPaths') {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${where}: protectedPaths must be a list of repo-relative paths`);
  return value.map((p, i) => {
    const at = `${where}: protectedPaths[${i}]`;
    if (typeof p !== 'string' || !p.trim()) throw new Error(`${at} must be a non-empty string`);
    if (p.includes('\\')) throw new Error(`${at} "${p}" must use forward slashes`);
    if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new Error(`${at} "${p}" must be relative to the repo, with no leading "/"`);
    if (p.split('/').includes('..')) throw new Error(`${at} "${p}" must not hold a ".." segment`);
    if (p !== p.trim() || p.startsWith('./') || p.endsWith('/')) throw new Error(`${at} "${p}" must name a file or a glob, with no outer space, no leading "./" and no trailing "/"`);
    if (p.split('/').every((part) => /[*?[]/.test(part))) throw new Error(`${at} "${p}" has a wildcard in every part, so it would stop edits across every project: name at least one folder or file in full`);
    return p;
  });
}

/**
 * The full deny list: the generic rules, then one `Edit(//**\/<path>)` per protected path.
 * The any-depth form `//**` also covers task worktrees of the same repo.
 * @param {{ deny?: unknown }} permissions parsed global/permissions.json
 * @param {{ projects?: unknown } | null | undefined} registry parsed projects.json; none means generic rules only
 * @returns {string[]}
 */
export function denyRules(permissions, registry) {
  const generic = permissions?.deny;
  if (!Array.isArray(generic) || generic.some((r) => typeof r !== 'string' || !r.trim())) {
    throw new Error('permissions.json: expected {"deny": [non-empty strings]}');
  }
  const projects = registry?.projects ?? [];
  if (!Array.isArray(projects)) throw new Error('projects.json: expected {"projects": [...]}');
  const edits = projects.flatMap((p, i) => parseProtectedPaths(p?.protectedPaths, `projects[${i}]${typeof p?.id === 'string' ? ` (${p.id})` : ''}`).map((path) => `Edit(//**/${path})`));
  return [...new Set([...generic, ...edits])];
}
