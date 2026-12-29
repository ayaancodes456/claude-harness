import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { QueueTimeout, status, withSlot } from "../gate/queue.mjs";

// The gate runs this suite inside a queue slot, which sets the flag; these tests need it unset.
delete process.env.HARNESS_QUEUE_HELD;

// Windows has no POSIX signals, and Git's `ps` does not take `-o`. These tests need both.
const posix = { skip: process.platform === "win32" && "needs POSIX signals and ps" };

const tmp = () => mkdtempSync(join(tmpdir(), "queue-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { pollMs: 5, onWait() {} };
const CLI = fileURLToPath(new URL("../gate/queue.mjs", import.meta.url));

test("FIFO order with one slot", async () => {
  const stateDir = tmp();
  const order = [];
  const job = (id) => withSlot(async () => { order.push(`start${id}`); await sleep(30); order.push(`end${id}`); }, { ...quiet, stateDir, slots: 1 });
  const all = [];
  for (const id of [1, 2, 3]) { all.push(job(id)); await sleep(15); }
  await Promise.all(all);
  assert.deepEqual(order, ["start1", "end1", "start2", "end2", "start3", "end3"]);
});

test("two slots allow two at once, never three", async () => {
  const stateDir = tmp();
  let now = 0, peak = 0;
  const job = () => withSlot(async () => { peak = Math.max(peak, ++now); await sleep(40); now--; }, { ...quiet, stateDir, slots: 2 });
  const all = [];
  for (let i = 0; i < 4; i++) { all.push(job()); await sleep(5); }
  await Promise.all(all);
  assert.equal(peak, 2);
});

test("a dead holder frees its slot and a dead waiter is dropped", async () => {
  const stateDir = tmp();
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const rec = JSON.stringify({ pid: dead, name: "ghost", dir: "/", at: 1 });
  mkdirSync(join(stateDir, "slots"), { recursive: true });
  mkdirSync(join(stateDir, "wait"), { recursive: true });
  writeFileSync(join(stateDir, "slots", "000000000000001-00000001-aaaaaa.json"), rec);
  writeFileSync(join(stateDir, "wait", "000000000000001-00000001-aaaaaa.json"), rec);
  let ran = false;
  await withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 5000 });
  assert.ok(ran);
  assert.deepEqual(readdirSync(join(stateDir, "wait")), []);
  assert.deepEqual(readdirSync(join(stateDir, "slots")), []);
});

test("a slot file of an older version counts while its owner lives, and is never removed", async (t) => {
  const stateDir = tmp();
  const holder = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => holder.kill("SIGKILL"));
  mkdirSync(join(stateDir, "slots"), { recursive: true });
  writeFileSync(join(stateDir, "slots", "slot-0.json"), JSON.stringify({ pid: holder.pid, name: "older", dir: "/", at: Date.now() }));
  await assert.rejects(withSlot(async () => {}, { ...quiet, stateDir, slots: 1, timeoutMs: 100 }), QueueTimeout);
  holder.kill("SIGKILL");
  await new Promise((r) => holder.on("close", r));
  let ran = false;
  await withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 5000 });
  assert.ok(ran);
  assert.deepEqual(readdirSync(join(stateDir, "slots")), ["slot-0.json"]);
});

test("held env runs at once without a slot", async () => {
  const stateDir = tmp();
  process.env.HARNESS_QUEUE_HELD = "1";
  try {
    await withSlot(async () => {
      await withSlot(async () => {
        assert.equal(status({ stateDir, slots: 1 }).holders.length, 0);
      }, { ...quiet, stateDir, slots: 1 });
    }, { ...quiet, stateDir, slots: 1 });
  } finally {
    delete process.env.HARNESS_QUEUE_HELD;
  }
});

test("a caller's own timeout throws and never runs the job", async () => {
  const stateDir = tmp();
  const hold = withSlot(() => sleep(400), { ...quiet, stateDir, slots: 1 });
  await sleep(30);
  let ran = false;
  await assert.rejects(withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 60 }), QueueTimeout);
  assert.equal(ran, false);
  assert.equal(status({ stateDir, slots: 1 }).waiters.length, 0);
  await hold;
});

test("with no timeout of its own, a job still waits after 46 minutes", async (t) => {
  const stateDir = tmp();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let free, ran = false;
  const hold = withSlot(() => new Promise((r) => { free = r; }), { ...quiet, stateDir, slots: 1 });
  await sleep(30);
  const next = withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1 });
  await sleep(30);
  t.mock.timers.tick(46 * 60_000);
  await sleep(100);
  assert.equal(ran, false);
  free();
  await Promise.all([hold, next]);
  assert.ok(ran);
});

test("a retry that passes `since` keeps its place ahead of later arrivals", async () => {
  const stateDir = tmp();
  const order = [];
  const job = (id, opts) => withSlot(async () => { order.push(id); }, { ...quiet, stateDir, slots: 1, ...opts });
  const since = Date.now() - 1000;
  let free;
  const hold = withSlot(() => new Promise((r) => { free = r; }), { ...quiet, stateDir, slots: 1 });
  await sleep(20);
  const later = job("later");
  const retry = job("retry", { since });
  free();
  await Promise.all([hold, later, retry]);
  assert.deepEqual(order, ["retry", "later"]);
});

test("CLI passes through exit code and sets the held env", () => {
  const env = { ...process.env, HARNESS_QUEUE_DIR: tmp(), HARNESS_QUEUE_SLOTS: "1" };
  delete env.HARNESS_QUEUE_HELD;
  const r = spawnSync(process.execPath, [CLI, "run", "--", process.execPath, "-e", "console.log(process.env.HARNESS_QUEUE_HELD); process.exit(7)"], { env, encoding: "utf8" });
  assert.equal(r.status, 7);
  assert.equal(r.stdout.trim(), "1");
  const s = spawnSync(process.execPath, [CLI, "status"], { env, encoding: "utf8" });
  assert.match(s.stdout, /idle/);
});

test("a live process that got the pid of an ended holder does not keep its slot", async (t) => {
  const stateDir = tmp();
  const other = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => other.kill("SIGKILL"));
  mkdirSync(join(stateDir, "slots"), { recursive: true });
  writeFileSync(join(stateDir, "slots", "000000000000001-00000001-aaaaaa.json"), JSON.stringify({ pid: other.pid, start: "Thu Jan  1 00:00:00 1970", name: "ended", dir: "/", at: Date.now() }));
  let ran = false;
  await withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 20_000 });
  assert.ok(ran);
});

test("a live holder with no start time to check keeps its slot for 90 minutes, not longer", async (t) => {
  const stateDir = tmp();
  const holder = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => holder.kill("SIGKILL"));
  mkdirSync(join(stateDir, "slots"), { recursive: true });
  const file = join(stateDir, "slots", "000000000000001-00000001-aaaaaa.json");
  const heldFor = (min) => writeFileSync(file, JSON.stringify({ pid: holder.pid, name: "unknown start", dir: "/", at: Date.now() - min * 60_000 }));
  heldFor(80);
  await assert.rejects(withSlot(async () => {}, { ...quiet, stateDir, slots: 1, timeoutMs: 600 }), QueueTimeout);
  heldFor(91);
  let ran = false;
  await withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 5000 });
  assert.ok(ran);
});

// The version that evicted idle holders took this option; it lets these tests fail there.
const EVICT_AT_ONCE = { idleChecks: 1 };

test("a live holder keeps its slot at any age, busy or idle", async (t) => {
  const stateDir = tmp();
  const holder = spawn(process.execPath, [CLI, "run", "--", "sleep", "60"], { stdio: "ignore", env: { ...process.env, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" } });
  t.after(() => holder.kill("SIGKILL"));
  await until(() => status({ stateDir, slots: 1 }).holders.length === 1);
  const [file] = readdirSync(join(stateDir, "slots"));
  const rec = JSON.parse(readFileSync(join(stateDir, "slots", file), "utf8"));
  assert.ok(rec.start);
  writeFileSync(join(stateDir, "slots", file), JSON.stringify({ ...rec, at: Date.now() - 100 * 60_000 }));
  await assert.rejects(withSlot(async () => {}, { ...quiet, stateDir, slots: 1, timeoutMs: 600, ...EVICT_AT_ONCE }), QueueTimeout);
  assert.equal(status({ stateDir, slots: 1 }).holders[0].pid, holder.pid);
});

test("the waiting line names a stuck run, and `kill <pid>` stops it and frees the slot", async (t) => {
  const stateDir = tmp();
  const env = { ...process.env, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
  const stuck = spawn(process.execPath, [CLI, "run", "--", "sleep", "60"], { stdio: "ignore", env });
  t.after(() => stuck.kill("SIGKILL"));
  await until(() => status({ stateDir, slots: 1 }).holders.length === 1);
  const next = spawn(process.execPath, [CLI, "run", "--", "true"], { stdio: ["ignore", "ignore", "pipe"], env });
  t.after(() => next.kill("SIGKILL"));
  const closed = new Promise((r) => next.on("close", r));
  let err = "";
  next.stderr.on("data", (d) => { err += d; });
  await until(() => err);
  assert.match(err, new RegExp(`Running: pid ${stuck.pid} for 0 min, sleep 60`));
  process.kill(stuck.pid);
  assert.equal(await closed, 0);
});

const viaShell = ["sh", "-c", '"$0" "$@"; true'];
for (const [title, wrap, readerGone] of [
  ["and the pid is printed while the command itself still runs", []],
  ["and the pid is printed while a child of the command still runs", viaShell],
  ["when nothing reads the job's output and the command itself still runs", [], true],
  ["when nothing reads the job's output and a child of the command still runs", viaShell, true],
]) {
  test(`after \`kill <pid>\`, the slot stays held ${title}`, posix, async (t) => {
    const stateDir = tmp();
    const env = { ...process.env, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
    const pidFile = join(stateDir, "pid");
    const script = `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`;
    const stuck = spawn(process.execPath, [CLI, "run", "--", ...wrap, process.execPath, "-e", script], { stdio: ["ignore", "ignore", "pipe"], env });
    t.after(() => stuck.kill("SIGKILL"));
    let err = "";
    stuck.stderr.on("data", (d) => { err += d; });
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8"));
    const pid = Number(readFileSync(pidFile, "utf8"));
    t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });

    const next = { ...quiet, stateDir, slots: 1 };
    if (readerGone) {
      stuck.stderr.destroy();
      process.kill(stuck.pid);
      await assert.rejects(withSlot(async () => {}, { ...next, timeoutMs: 2500 }), QueueTimeout);
      return;
    }
    process.kill(stuck.pid);
    await sleep(300);
    process.kill(stuck.pid);
    await until(() => err.includes(`kill -9 ${pid} (not ${stuck.pid},`));
    await assert.rejects(withSlot(async () => {}, { ...next, timeoutMs: 300 }), QueueTimeout);
    process.kill(pid, "SIGKILL");
    let ran = false;
    await withSlot(async () => { ran = true; }, { ...next, timeoutMs: 10_000 });
    assert.ok(ran);
  });
}

test("the waiting line names a stopped first waiter when nothing runs", async (t) => {
  const stateDir = tmp();
  mkdirSync(join(stateDir, "wait"), { recursive: true });
  writeFileSync(join(stateDir, "wait", "000000000000001-00000001-aaaaaa.json"), JSON.stringify({ pid: process.pid, name: "stopped", dir: "/", at: 1 }));
  const next = spawn(process.execPath, [CLI, "run", "--", "true"], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" } });
  t.after(() => next.kill("SIGKILL"));
  let err = "";
  next.stderr.on("data", (d) => { err += d; });
  await until(() => err);
  assert.match(err, new RegExp(`Running: none, first in line is pid ${process.pid}`));
});

const WORKER = `
import { appendFileSync, existsSync } from "node:fs";
import { QueueTimeout, withSlot } from ${JSON.stringify(new URL("../gate/queue.mjs", import.meta.url).href)};
const { log, name, holdMs = 0, untilFile, dieAfter, dieWaitingMs, retry, ...opts } = JSON.parse(process.argv[1]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = () => process.kill(process.pid, "SIGKILL");
const waiting = dieWaitingMs && setTimeout(die, dieWaitingMs);
const since = opts.since ?? Date.now();
for (;;) {
  try {
    await withSlot(async () => {
      clearTimeout(waiting);
      appendFileSync(log, "start " + name + "\\n");
      await sleep(holdMs);
      while (untilFile && !existsSync(untilFile)) await sleep(5);
      appendFileSync(log, "end " + name + "\\n");
      if (dieAfter) die();
    }, { slots: 1, pollMs: 5, onWait() {}, ...opts, since });
    break;
  } catch (e) {
    if (!(e instanceof QueueTimeout) || !retry) throw e;
  }
}`;

function worker(opts, env = {}) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", WORKER, JSON.stringify(opts)], { stdio: "ignore", env: { ...process.env, ...env } });
  child.closed = new Promise((r) => child.on("close", r));
  return child;
}

async function until(check) {
  for (let i = 0; i < 2000; i++) { if (check()) return; await sleep(5); }
  assert.fail(`never happened: ${check}`);
}

function fakePs(root, cases) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ps"), `#!/bin/sh\ncd "${root}"\ncase "$*" in\n${cases}\nesac\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

// A fake reader of process start times: `ps` on POSIX, and the CIM call on Windows. run.mjs tries <name> plus each
// PATHEXT ending first, so powershell.exe.cmd answers for powershell.exe. Each read of a pid takes the next answer that
// answer() gave it, and the last answer stays. "" is a failed read, and so is a pid with no answers.
function fakeStarts(root) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const script = join(root, "starts.mjs");
  writeFileSync(script, `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const pid = /ProcessId=(\\d+)|-p (\\d+)/.exec(process.argv.slice(2).join(" "))?.slice(1).find(Boolean);
const file = ${JSON.stringify(root)} + "/starts-" + pid + ".json";
const answers = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [""];
if (answers.length > 1) writeFileSync(file, JSON.stringify(answers.slice(1)));
if (!answers[0]) process.exit(1);
console.log(answers[0]);
`);
  if (process.platform === "win32") writeFileSync(join(bin, "powershell.exe.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  else writeFileSync(join(bin, "ps"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return {
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
    answer: (pid, ...starts) => writeFileSync(join(root, `starts-${pid}.json`), JSON.stringify(starts)),
  };
}

// A live holder whose start the fake reader answers with `starts`, and a waiter that tries for `timeoutMs`.
async function holderAndWaiter(t, { start, starts, heldMin = 0, timeoutMs = 3000 }) {
  const stateDir = tmp();
  const fake = fakeStarts(stateDir);
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => holder.kill("SIGKILL"));
  fake.answer(holder.pid, ...starts);
  mkdirSync(join(stateDir, "slots"), { recursive: true });
  const slot = join(stateDir, "slots", "000000000000001-00000001-aaaaaa.json");
  writeFileSync(slot, JSON.stringify({ pid: holder.pid, start, name: "holder", dir: "/", at: Date.now() - heldMin * 60_000 }));
  const log = join(stateDir, "log");
  writeFileSync(log, "");
  const next = worker({ stateDir, log, name: "next", timeoutMs }, fake.env);
  t.after(() => next.kill("SIGKILL"));
  await next.closed;
  return { waiterRan: readFileSync(log, "utf8") !== "", slotKept: existsSync(slot) };
}

test("a live holder older than 90 minutes keeps its slot when one read of its start fails", async (t) => {
  assert.deepEqual(await holderAndWaiter(t, { start: "S", starts: ["", "S"], heldMin: 100 }), { waiterRan: false, slotKept: true });
});

test("a live holder older than 90 minutes keeps its slot when every read of its start fails", async (t) => {
  assert.deepEqual(await holderAndWaiter(t, { start: "S", starts: [""], heldMin: 100 }), { waiterRan: false, slotKept: true });
});

// On Windows the first read stays in the start cache for a minute, so the second read must go past the cache.
test("a job keeps its place when a read gives the start of an older process with its pid, and a fresh read gives its own", async (t) => {
  assert.deepEqual(await holderAndWaiter(t, { start: "NEW", starts: ["OLD", "NEW"] }), { waiterRan: false, slotKept: true });
});

test("a job keeps its place when a read gives the start of an older process with its pid, and the fresh read fails", async (t) => {
  assert.deepEqual(await holderAndWaiter(t, { start: "NEW", starts: ["OLD", ""], heldMin: 100 }), { waiterRan: false, slotKept: true });
});

test("a waiter whose ticket another process removed writes it again, and gets the slot", async () => {
  const stateDir = tmp();
  let free;
  const hold = withSlot(() => new Promise((r) => { free = r; }), { ...quiet, stateDir, slots: 1 });
  await until(() => status({ stateDir, slots: 1 }).holders.length === 1);
  let ran = false;
  const next = withSlot(async () => { ran = true; }, { ...quiet, stateDir, slots: 1, timeoutMs: 5000 });
  const wait = join(stateDir, "wait");
  await until(() => readdirSync(wait).length === 1);
  rmSync(join(wait, readdirSync(wait)[0]));
  free();
  await Promise.all([hold, next]);
  assert.ok(ran);
});

function psThatPausesOn(root, pid) {
  const env = fakePs(root, `*"-p ${pid}") if mkdir paused 2>/dev/null; then while [ ! -e go ]; do sleep 0.02; done; fi;;`);
  return { env, paused: () => existsSync(join(root, "paused")), go: () => writeFileSync(join(root, "go"), "") };
}

for (const [title, { idle, earlier, cleaner }] of Object.entries({
  "the first waiter, slow to clean up a dead holder": { cleaner: "waiter" },
  "a later waiter, slow to clean up a dead holder": { cleaner: "waiter", earlier: true },
  "`status`, slow to clean up a dead holder": { cleaner: "status" },
  "a waiter, slow to judge an old idle holder that then ends": { cleaner: "waiter", idle: true },
})) {
  test(`the next holder keeps its slot from ${title}`, posix, async (t) => {
    const stateDir = tmp();
    const log = join(stateDir, "log");
    writeFileSync(log, "");
    const logged = (line) => readFileSync(log, "utf8").split("\n").includes(line);
    const start = (opts, env) => { const w = worker({ stateDir, log, ...opts }, env); t.after(() => w.kill("SIGKILL")); return w; };

    const old = start({ name: "old", untilFile: join(stateDir, "end-old") });
    await until(() => logged("start old"));
    const oldSlot = join(stateDir, "slots", readdirSync(join(stateDir, "slots"))[0]);
    const rec = JSON.parse(readFileSync(oldSlot, "utf8"));
    if (idle) {
      writeFileSync(oldSlot, JSON.stringify({ ...rec, at: Date.now() - 100 * 60_000 }));
    } else {
      old.kill("SIGKILL");
      await old.closed;
      writeFileSync(oldSlot, JSON.stringify({ ...rec, pid: process.pid, start: "the pid has a new owner" }));
    }

    const earlierTicket = join(stateDir, "wait", "000000000000001-00000001-aaaaaa.json");
    if (earlier) writeFileSync(earlierTicket, JSON.stringify({ pid: process.pid, name: "earlier", dir: "/", at: 1 }));
    const ps = psThatPausesOn(stateDir, idle ? old.pid : process.pid);
    const slow = cleaner === "status"
      ? spawn(process.execPath, [CLI, "status"], { stdio: "ignore", env: { ...process.env, ...ps.env, HARNESS_QUEUE_DIR: stateDir } })
      : start({ name: "slow", timeoutMs: 3000, ...EVICT_AT_ONCE }, ps.env);
    const slowClosed = new Promise((r) => slow.on("close", r));
    await until(ps.paused);

    if (idle) { writeFileSync(join(stateDir, "end-old"), ""); await old.closed; }
    rmSync(earlierTicket, { force: true });
    const next = start({ name: "next", since: 1000, untilFile: join(stateDir, "end-next") });
    await until(() => logged("start next"));
    ps.go();
    await slowClosed;

    assert.equal(logged("start slow"), false);
    assert.deepEqual(status({ stateDir, slots: 1 }).holders.map((h) => h.pid), [next.pid]);
  });
}

test("many processes that end, die or retry never overlap", async () => {
  const stateDir = tmp();
  const log = join(stateDir, "log");
  writeFileSync(log, "");
  const all = [];
  for (let i = 0; i < 16; i++) {
    const kind = i % 4;
    all.push(worker({
      stateDir, log, name: String(i), holdMs: i % 7,
      dieAfter: kind === 1,
      dieWaitingMs: kind === 2 ? 100 + 40 * i : undefined,
      ...(kind === 3 && { retry: true, timeoutMs: 20 + i }),
    }).closed);
    if (kind === 0) status({ stateDir });
  }
  await Promise.all(all);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  for (let i = 0; i < lines.length; i += 2) assert.deepEqual([lines[i], lines[i + 1]], [`start ${lines[i].slice(6)}`, `end ${lines[i].slice(6)}`]);
  const ran = new Set(lines.map((l) => Number(l.split(" ")[1])));
  for (let i = 0; i < 16; i++) if (i % 4 !== 2) assert.ok(ran.has(i), `job ${i} never ran`);
});

async function spawnSignalLogger(t, dir, name, wrap = (cmd) => cmd, opts = {}) {
  const file = join(dir, name);
  const script = `const { appendFileSync } = require("fs"); for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => appendFileSync(${JSON.stringify(file)}, s + "\\n")); appendFileSync(${JSON.stringify(file)}, process.pid + "\\n"); setTimeout(() => {}, 60000)`;
  const [cmd, ...args] = wrap([process.execPath, "-e", script]);
  const started = spawn(cmd, args, { stdio: "ignore", ...opts });
  t.after(() => started.kill("SIGKILL"));
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);
  await until(() => lines().length);
  const pid = Number(lines()[0]);
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
  return { started, pid, signals: () => lines().slice(1) };
}

const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ENDED = "Thu Jan  1 00:00:00 2026";

test("a stop leaves alone a new process that got the pid of an ended child, and does not wait for it", posix, async (t) => {
  const stateDir = tmp();
  const other = await spawnSignalLogger(t, stateDir, "other");
  const psEnv = fakePs(stateDir, `*-A*) [ -e endedChild ] && cat endedChild;;\n*"-p ${other.pid}") mkdir looked 2>/dev/null && exit 1;;`);
  const env = { ...process.env, ...psEnv, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
  const job = await spawnSignalLogger(t, stateDir, "job", (cmd) => [process.execPath, CLI, "run", "--", ...cmd], { env });
  const closed = new Promise((r) => job.started.on("close", r));

  writeFileSync(join(stateDir, "endedChild"), `${other.pid} ${job.pid} ${ENDED}\n`);
  job.started.kill("SIGTERM");
  await until(() => job.signals().length === 1 && other.signals().length === 1);
  rmSync(join(stateDir, "endedChild"));
  job.started.kill("SIGHUP");
  await until(() => job.signals().length === 2);
  await sleep(300);
  process.kill(job.pid, "SIGKILL");
  const freed = await Promise.race([closed.then(() => true), sleep(5000).then(() => false)]);
  assert.deepEqual({ later: other.signals().slice(1), freed }, { later: [], freed: true });
});

test("a stop that comes after every process of the job ended signals nothing", posix, async (t) => {
  const stateDir = tmp();
  const other = await spawnSignalLogger(t, stateDir, "other");
  const psEnv = fakePs(stateDir, `*-A*) [ -e endedChild ] && cat endedChild;;\n*-p*) if [ -e arm ] && mkdir paused 2>/dev/null; then while [ ! -e go ]; do sleep 0.02; done; fi;;`);
  const env = { ...process.env, ...psEnv, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
  const inShell = (cmd) => [process.execPath, CLI, "run", "--", "sh", "-c", 'echo $$ > shell; "$0" "$@"; true', ...cmd];
  const job = await spawnSignalLogger(t, stateDir, "job", inShell, { env, cwd: stateDir, stdio: ["ignore", "ignore", "pipe"] });
  const closed = new Promise((r) => job.started.on("close", r));
  let err = "";
  job.started.stderr.on("data", (d) => { err += d; });
  const shell = Number(readFileSync(join(stateDir, "shell"), "utf8"));

  job.started.kill("SIGTERM");
  await until(() => err.includes(`kill -9 ${job.pid} `) && !running(shell));
  // Both later stops arrive while the wait loop is inside `ps`, so they run together before its next look.
  writeFileSync(join(stateDir, "arm"), "");
  await until(() => existsSync(join(stateDir, "paused")));
  process.kill(job.pid, "SIGKILL");
  await until(() => !running(job.pid));
  writeFileSync(join(stateDir, "endedChild"), `${shell} 1 ${ENDED}\n${other.pid} ${shell} ${ENDED}\n`);
  job.started.kill("SIGINT");
  job.started.kill("SIGHUP");
  await sleep(50);
  writeFileSync(join(stateDir, "go"), "");
  await closed;
  await sleep(300);
  assert.deepEqual(other.signals(), []);
});

test("a stop still reaches the job's children, and keeps the slot, when `ps` fails at first", posix, async (t) => {
  const stateDir = tmp();
  const psEnv = fakePs(stateDir, "*-A*) mkdir failed 2>/dev/null && exit 1;;");
  const env = { ...process.env, ...psEnv, HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
  const job = await spawnSignalLogger(t, stateDir, "job", (cmd) => [process.execPath, CLI, "run", "--", ...viaShell, ...cmd], { env });
  job.started.kill("SIGTERM");
  await sleep(2500);
  assert.deepEqual({ signals: job.signals(), holders: status({ stateDir, slots: 1 }).holders.map((h) => h.pid) }, { signals: ["SIGTERM"], holders: [job.started.pid] });
});

test("a stop still reaches the command itself, and names it, when `ps` always fails", posix, async (t) => {
  const stateDir = tmp();
  const env = { ...process.env, ...fakePs(stateDir, "*) exit 1;;"), HARNESS_QUEUE_DIR: stateDir, HARNESS_QUEUE_SLOTS: "1" };
  const job = await spawnSignalLogger(t, stateDir, "job", (cmd) => [process.execPath, CLI, "run", "--", ...cmd], { env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  job.started.stderr.on("data", (d) => { err += d; });
  job.started.kill("SIGTERM");
  await until(() => err);
  assert.match(err, new RegExp(`kill -9 ${job.pid} \\(not ${job.started.pid},`));
  await until(() => job.signals().length);
  assert.deepEqual(job.signals(), ["SIGTERM"]);
});

for (const [sig, code] of [["INT", 130], ["TERM", 143], ["HUP", 129], ["KILL", 137]]) {
  test(`a job that SIG${sig} ends gives exit code ${code}`, () => {
    const env = { ...process.env, HARNESS_QUEUE_DIR: tmp(), HARNESS_QUEUE_SLOTS: "1" };
    assert.equal(spawnSync(process.execPath, [CLI, "run", "--", "sh", "-c", `kill -${sig} $$`], { env }).status, code);
  });
}
