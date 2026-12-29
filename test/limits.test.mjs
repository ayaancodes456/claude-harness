import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { desktopSessionsDir } from '../limits.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'limits-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('desktopSessionsDir', () => {
  test('macOS keeps the Application Support folder', () => {
    assert.equal(desktopSessionsDir({ platform: 'darwin', home: '/Users/x', env: {} }), join('/Users/x', 'Library', 'Application Support', 'Claude', 'claude-code-sessions'));
  });
  test('Windows finds the profile folder under LOCALAPPDATA/Claude-Data', () => {
    const local = join(tmp, 'Local');
    mkdirSync(join(local, 'Claude-Data', 'claude_abc', 'claude-code-sessions'), { recursive: true });
    mkdirSync(join(local, 'Claude-Data', 'other'), { recursive: true });
    assert.equal(desktopSessionsDir({ platform: 'win32', home: tmp, env: { LOCALAPPDATA: local } }), join(local, 'Claude-Data', 'claude_abc', 'claude-code-sessions'));
  });
  test('Windows with no profile folder falls back to APPDATA/Claude', () => {
    const roaming = join(tmp, 'Roaming');
    assert.equal(desktopSessionsDir({ platform: 'win32', home: tmp, env: { LOCALAPPDATA: join(tmp, 'none'), APPDATA: roaming } }), join(roaming, 'Claude', 'claude-code-sessions'));
  });
});
