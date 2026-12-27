// One work item, one branch: a session claims an item before it starts.
//   node claim.mjs repo:item branch [working|released]
// The claim is one line in wiki/topics/owner-requests.md of the main checkout. It lasts 12 hours.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { canonicalItem, liveClaims, repoAliases, sharedQueue } from './coord.mjs';

const PREFIXES = ['claude/', 'task/'];

function claim(raw, branch, state = 'working') {
  if (!/^[\w.-]+:[\w.#/-]+$/.test(raw ?? '') || !/^[\x21-\x7e]+$/.test(branch) ||
      !PREFIXES.some(prefix => branch?.startsWith(prefix)) || !['working', 'released'].includes(state)) {
    throw Error('Usage: node claim.mjs repo:item claude/branch|task/branch [working|released]');
  }
  execFileSync('git', ['check-ref-format', 'refs/heads/' + branch]);
  const file = sharedQueue(import.meta.dirname);
  const root = dirname(dirname(dirname(file)));
  const registry = join(root, 'projects.json');
  let aliases;
  try {
    aliases = repoAliases(existsSync(registry) ? JSON.parse(readFileSync(registry, 'utf8')).projects : []);
  } catch {
    throw Error('Cannot read project registry: ' + registry);
  }
  const item = canonicalItem(raw, aliases);
  const sameBranch = c => c.branch.toLowerCase() === branch.toLowerCase();
  // SQLite releases the exclusive lock even when the process is killed.
  const database = join(root, '.git', 'claims.sqlite');
  let db;
  try {
    db = new DatabaseSync(database, { timeout: 1500 });
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db?.close();
    throw Error((error.errcode === 5 ? 'Queue busy. Retry shortly. ' : 'Cannot lock database: ') + database);
  }
  try {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const now = new Date();
    const claims = liveClaims(text, now, aliases);
    const same = claims.find(c => c.item === item && sameBranch(c));
    if (state === 'released' && !same) throw Error('No matching live claim to release');
    if (state === 'working') {
      const conflict = claims.find(c => c !== same && (c.item === item ||
        (sameBranch(c) && c.item.split(':')[0] === item.split(':')[0])));
      if (conflict) throw Error('Already claimed: ' + conflict.item + ' on ' + conflict.branch);
    }
    const line = '- ' + now.toISOString() + ' cos | ' + [item, branch, state].join(' | ');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, (!text || text.endsWith('\n') ? '' : '\n') + line + '\n');
    console.log(line);
  } finally {
    db.close();
  }
}

try {
  claim(...process.argv.slice(2));
} catch (error) {
  console.error('claim:', error.message);
  process.exitCode = 1;
}
