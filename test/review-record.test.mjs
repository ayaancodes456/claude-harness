import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { evaluatePr } from '../cos-tools.mjs';
import { parseReview, readBlocks, reviewRecordLine, runReviewRecord, writeBlock } from '../review-record.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const finding = (over = {}) => ({ severity: 'medium', area: 'correctness', file: 'cos-tools.mjs', line: 181, text: 'a real problem', ...over });
const rec = (over = {}) => ({ version: 1, commit: HEAD, base: 'main', reviewer: 'opus', covers: ['correctness', 'scope', 'security'], verdict: 'pass', scope: 'pass', findings: [], ...over });
const invalid = (value, message) => assert.throws(() => parseReview(value), message);

describe('parseReview', () => {
  test('accepts a valid record, with and without findings', () => {
    assert.equal(parseReview(rec()).verdict, 'pass');
    assert.equal(parseReview(rec({ verdict: 'findings', findings: [finding({ severity: 'high' })] })).findings.length, 1);
    assert.equal(parseReview(rec({ reviewer: 'sonnet-4.5' })).reviewer, 'sonnet-4.5');
  });

  test('rejects an unknown or missing key', () => {
    invalid({ ...rec(), extra: 1 }, /unknown key "extra"/);
    const { base, ...noBase } = rec();
    invalid(noBase, /missing key "base"/);
    invalid(rec({ findings: [{ ...finding(), extra: 1 }] }), /finding 1: unknown key "extra"/);
    invalid('text', /expected an object/);
  });

  test('rejects a wrong version, commit, base or reviewer', () => {
    invalid(rec({ version: 2 }), /version must be 1/);
    invalid(rec({ commit: 'abc1234' }), /40-hex/);
    invalid(rec({ base: 'my branch' }), /base/);
    invalid(rec({ base: '' }), /base/);
    invalid(rec({ reviewer: 'bob' }), /must name a model/);
  });

  test('rejects covers that miss an area or name another', () => {
    invalid(rec({ covers: ['correctness', 'scope'] }), /covers must include/);
    invalid(rec({ covers: ['correctness', 'scope', 'security', 'style'] }), /covers must include/);
  });

  test('rejects an unknown verdict or scope word', () => {
    invalid(rec({ verdict: 'fail' }), /verdict must be/);
    invalid(rec({ scope: 'findings' }), /scope must be/);
  });

  test('rejects a bad finding: severity, area, file, line, text', () => {
    invalid(rec({ findings: [finding({ severity: 'info' })] }), /severity/);
    invalid(rec({ findings: [finding({ area: 'style' })] }), /area/);
    for (const file of ['', '/etc/passwd', 'C:\\x.js', '../x.js']) invalid(rec({ findings: [finding({ file })] }), /relative path/);
    for (const line of [0, -1, 1.5, '3']) invalid(rec({ findings: [finding({ line })] }), /line must be an integer/);
    invalid(rec({ findings: [finding({ text: '  ' })] }), /text must be/);
    invalid(rec({ findings: [finding({ text: 'x'.repeat(4001) })] }), /text must be/);
  });

  test('caps findings at 32 and nits at 5', () => {
    parseReview(rec({ findings: Array.from({ length: 32 }, () => finding({ severity: 'low' })) }));
    invalid(rec({ findings: Array.from({ length: 33 }, () => finding({ severity: 'low' })) }), /at most 32/);
    parseReview(rec({ findings: Array.from({ length: 5 }, () => finding({ severity: 'nit' })) }));
    invalid(rec({ findings: Array.from({ length: 6 }, () => finding({ severity: 'nit' })) }), /at most 5 nits/);
  });

  test('a high or critical finding blocks a pass verdict', () => {
    for (const severity of ['high', 'critical']) invalid(rec({ findings: [finding({ severity })] }), /blocks verdict "pass"/);
  });

  test('a high or critical scope finding blocks a scope pass', () => {
    const f = finding({ severity: 'high', area: 'scope' });
    invalid(rec({ verdict: 'findings', scope: 'pass', findings: [f] }), /blocks scope "pass"/);
    parseReview(rec({ verdict: 'findings', scope: 'fail', findings: [f] }));
  });
});

describe('the record block', () => {
  test('round trips through a PR body and through a comment', () => {
    const r = rec({ verdict: 'findings', findings: [finding({ text: 'closes the comment --> early, and <b>tags</b>' })] });
    const block = writeBlock(r);
    assert.match(block, /^<!-- harness-review-record\n/);
    assert.equal(block.match(/-->/g).length, 1, 'only the closing arrow');
    const inBody = readBlocks(`## Why\n\nSome text\n\n${block}\n\nmore`);
    assert.deepEqual(inBody.map((b) => b.record), [r]);
    const inComment = readBlocks(block);
    assert.deepEqual(inComment.map((b) => b.record), [r]);
  });

  test('writeBlock refuses an invalid record', () => {
    assert.throws(() => writeBlock(rec({ commit: 'x' })), /40-hex/);
  });

  test('readBlocks reports an invalid block with its commit, and a broken one with the sha it finds', () => {
    const bad = `<!-- harness-review-record\n${JSON.stringify(rec({ verdict: 'maybe' }))}\n-->`;
    const [a] = readBlocks(bad);
    assert.match(a.error, /verdict/);
    assert.equal(a.commit, HEAD);
    const [b] = readBlocks(`<!-- harness-review-record\n{"commit": "${HEAD}", oops\n-->`);
    assert.match(b.error, /not valid JSON/);
    assert.equal(b.commit, HEAD);
    assert.deepEqual(readBlocks('no block here'), []);
  });
});

describe('pr-check review-record line', () => {
  const block = (r) => writeBlock(r);
  const brokenBlock = `<!-- harness-review-record\n{"commit": "${HEAD}", oops\n-->`;
  const prOf = (blocks, over = {}) => ({ author: { login: 'me' }, body: 'text', headRefOid: HEAD, baseRefName: 'main', comments: blocks.map((b) => ({ author: { login: 'me' }, body: b })), ...over });
  const line = (pr, trusted = ['me']) => reviewRecordLine(pr, pr.headRefOid, trusted);
  const by = (login, body) => ({ author: { login }, body });

  test('pass: a valid passing record for the head', () => {
    const r = line(prOf([block(rec({ findings: [finding({ severity: 'nit' }), finding({ severity: 'low' })] }))]));
    assert.equal(r.status, 'pass');
    assert.match(r.note, /typed review of aaaaaaa by opus: correctness, scope, security; 2 findings, 1 nits/);
  });

  test('pass: a record in the body of a PR by a trusted login counts', () => {
    assert.equal(line(prOf([], { body: `x\n${block(rec())}` })).status, 'pass');
  });

  test('FAIL: findings, with the count of high/critical and the first as file:line', () => {
    const r = line(prOf([block(rec({ verdict: 'findings', findings: [finding({ severity: 'low' }), finding({ severity: 'high', file: 'a/b.mjs', line: 9 })] }))]));
    assert.equal(r.status, 'FAIL');
    assert.match(r.note, /1 high\/critical; first: a\/b\.mjs:9/);
  });

  test('FAIL: a scope fail', () => {
    const r = line(prOf([block(rec({ verdict: 'findings', scope: 'fail', findings: [finding({ area: 'scope', severity: 'medium', file: 's.md', line: 2 })] }))]));
    assert.equal(r.status, 'FAIL');
    assert.match(r.note, /scope fail/);
  });

  test('FAIL: an invalid block for the head, with the validator message', () => {
    const r = line(prOf([`<!-- harness-review-record\n${JSON.stringify(rec({ reviewer: 'bob' }))}\n-->`]));
    assert.equal(r.status, 'FAIL');
    assert.match(r.note, /invalid: review: reviewer must name a model/);
  });

  test('FAIL: a record for another base than the PR base; a PR with no known base accepts any', () => {
    const r = line(prOf([block(rec({ base: 'dev' }))]));
    assert.equal(r.status, 'FAIL');
    assert.match(r.note, /for base "dev", the PR base is "main"/);
    assert.equal(line(prOf([block(rec({ base: 'dev' }))], { baseRefName: undefined })).status, 'pass');
  });

  test('FAIL: one valid and one invalid for the head', () => {
    const bad = `<!-- harness-review-record\n${JSON.stringify(rec({ verdict: 'maybe' }))}\n-->`;
    assert.equal(line(prOf([block(rec()), bad])).status, 'FAIL');
    assert.equal(line(prOf([bad, block(rec())])).status, 'FAIL');
  });

  test('FAIL: a later pass does not erase findings on the same head', () => {
    const found = block(rec({ verdict: 'findings', findings: [finding()] }));
    assert.equal(line(prOf([found, block(rec())])).status, 'FAIL');
  });

  test('FAIL: a broken block that names no commit, from an allowed author (fail closed)', () => {
    const r = line(prOf(['<!-- harness-review-record\n{oops\n-->']));
    assert.equal(r.status, 'FAIL');
    assert.match(r.note, /not valid JSON/);
  });

  test('FLAG: no record at all, with the how-to', () => {
    const r = line(prOf([]));
    assert.equal(r.status, 'FLAG');
    assert.match(r.note, /no review record.*cos\.mjs review-record/);
  });

  test('FLAG: only a record of an older commit, naming both', () => {
    const r = line(prOf([block(rec({ commit: OLD }))]));
    assert.equal(r.status, 'FLAG');
    assert.match(r.note, /the review is of bbbbbbb, the head is aaaaaaa: review the new commit/);
  });

  test('FLAG: head unknown', () => {
    assert.equal(reviewRecordLine(prOf([block(rec())]), '').status, 'FLAG');
  });

  test('a stranger\'s comment is ignored: a pass record gives no pass, a broken block gives no FAIL', () => {
    const stranger = (b) => prOf([], { comments: [by('stranger', b)] });
    assert.equal(line(stranger(block(rec()))).status, 'FLAG');
    assert.equal(line(stranger(brokenBlock)).status, 'FLAG');
    assert.equal(line(stranger(block(rec({ verdict: 'findings', findings: [finding()] })))).status, 'FLAG');
    const both = prOf([brokenBlock, block(rec())], { comments: [by('stranger', brokenBlock), by('me', block(rec()))] });
    assert.equal(line(both).status, 'pass');
  });

  test('only a trusted login counts (any case): a PR author off the list gives no record, in the body or a comment', () => {
    const own = prOf([], { author: { login: 'Me' }, comments: [by('ME', block(rec()))] });
    assert.equal(line(own).status, 'pass');
    const theirs = prOf([], { author: { login: 'mallory' }, body: block(rec()), comments: [by('mallory', block(rec()))] });
    assert.equal(line(theirs).status, 'FLAG');
    assert.equal(line(theirs, ['Mallory']).status, 'pass');
    const boss = prOf([], { author: { login: 'mallory' }, comments: [by('boss', block(rec()))] });
    assert.equal(line(boss, ['Boss']).status, 'pass');
  });

  test('writeBlock refuses a block over 30,000 characters', () => {
    const big = rec({ verdict: 'findings', findings: Array.from({ length: 20 }, () => finding({ severity: 'low', text: 'x'.repeat(3500) })) });
    assert.throws(() => writeBlock(big), /shorten the finding texts/);
    assert.throws(() => writeBlock(rec({ verdict: 'findings', findings: Array.from({ length: 10 }, () => finding({ severity: 'low', text: 'x'.repeat(3500) })) })), /shorten the finding texts/);
    writeBlock(rec({ verdict: 'findings', findings: Array.from({ length: 5 }, () => finding({ severity: 'low', text: 'x'.repeat(3500) })) }));
  });

  test('evaluatePr: a missing record is a FLAG and ok stays true; the record is not the reviewer line', () => {
    const empty = evaluatePr(prOf([]));
    assert.equal(empty.lines.find((l) => l.name === 'review-record').status, 'FLAG');
    assert.equal(empty.lines.some((l) => l.name === 'review-record' && l.status === 'FAIL'), false);
    const pr = prOf([block(rec({ reviewer: 'opus' }))]);
    const r = evaluatePr(pr, { trusted: ['me'] });
    assert.equal(r.lines.find((l) => l.name === 'review-record').status, 'pass');
    assert.equal(r.lines.find((l) => l.name === 'reviewer').status, 'FAIL', 'a record names no body reviewer');
    assert.equal(evaluatePr(prOf([block(rec({ verdict: 'findings', findings: [finding()] }))]), { trusted: ['me'] }).ok, false);
  });
});

describe('cos.mjs review-record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-record-'));
  const file = (name, value) => {
    const f = join(dir, name);
    writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value));
    return f;
  };
  const run = (args) => {
    const out = [];
    const err = [];
    const code = runReviewRecord(args, { out: (s) => out.push(s), err: (s) => err.push(s) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  test('prints the block for a valid record, with and without --commit', () => {
    const f = file('ok.json', rec());
    assert.equal(run([f]).code, 0);
    const r = run([f, '--commit', HEAD]);
    assert.equal(r.code, 0);
    assert.equal(readBlocks(r.out)[0].record.commit, HEAD);
  });

  test('exits 1 with the reason for an invalid record, a wrong commit and a missing file', () => {
    assert.match(run([file('bad.json', rec({ reviewer: 'bob' }))]).err, /reviewer must name a model/);
    assert.equal(run([file('bad2.json', rec({ reviewer: 'bob' }))]).code, 1);
    const wrong = run([file('ok2.json', rec()), '--commit', OLD]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.err, new RegExp(`names commit ${HEAD}, not ${OLD}`));
    assert.equal(run([join(dir, 'missing.json')]).code, 1);
    assert.equal(run([]).code, 1);
  });
});
