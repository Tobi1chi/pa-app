import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { daily } from "../src/daily.ts";
import { requestJob, serveJobRequests } from "../src/job-requests.ts";

const at = (s: string) => Date.parse(s + "+08:00");
test("到点跑一次，错过补跑，失败半小时后再试", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "daily-"));
  const path = join(dir.path, "d.json");
  let now = at("2026-12-01T09:00:00"), ran: string[] = [], ok = true;
  const make = () => daily(path, [{ name: "dream", at: "08:00", run: async d => {
    ran.push(d); return { ok, status: ok ? "done" : "failed" };
  } }], () => now);
  let tick = make();
  await tick(); assert.deepEqual(ran, []);
  now = at("2026-12-02T07:59:00"); await tick(); assert.deepEqual(ran, []);
  now = at("2026-12-02T08:00:00"); await tick(); await tick(); assert.deepEqual(ran, ["2026-12-02"]);
  now = at("2026-12-04T22:00:00"); ok = false; tick = make();
  await tick(); await tick(); assert.equal(ran.length, 2);
  ok = true; now += 1_800_001; await tick(); await tick(); assert.equal(ran.length, 3);
});

test("手动文件请求和定时任务合用同一次运行，未来日期不推进定时进度", async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "pa-job-"));
  const path = join(dir.path, "daily.json");
  let now = at("2026-12-01T09:00:00");
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const runs: string[] = [];
  const tick = daily(path, [{ name: "dream", at: "08:00", async run(date) {
    runs.push(date);
    if (runs.length === 1) { entered.resolve(); await finish.promise; }
    return { status: "done", ok: true, event: "dream.done" };
  } }], () => now);
  now = at("2026-12-02T09:00:00");
  const stop = serveJobRequests(dir.path, tick, process.pid, 5);
  t.after(stop);
  const cli = requestJob(dir.path, process.pid, "dream", () => true, 2000);
  await entered.promise;
  const scheduled = tick();
  finish.resolve();
  assert.deepEqual(await cli, { status: "done", ok: true, event: "dream.done" });
  await scheduled;
  assert.deepEqual(runs, ["2026-12-02"]);
  assert.equal((await tick.run("dream", "2026-12-03")).status, "done");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).dream, "2026-12-02");
  assert.equal((await tick.run("dream", "2026-02-30")).ok, false);
});

test("pa dream and digest fail quickly when their instance is stopped", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "pa-job-stopped-"));
  for (const job of ["dream", "digest"]) {
    const child = spawnSync(process.execPath, [new URL("../../../bin/pa.mjs", import.meta.url).pathname, job],
      { env: { PA_RUN: dir.path }, encoding: "utf8" });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /没在运行/);
  }
});

test("pa dream and digest reach the running owner process", { timeout: 5000 }, async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "pa-job-process-"));
  const data = join(dir.path, "data");
  const requests = new URL("../src/job-requests.ts", import.meta.url).href;
  const script = `import { serveJobRequests } from ${JSON.stringify(requests)};
    serveJobRequests(${JSON.stringify(data)}, { async run(name) {
      return { ok: true, status: 'done', event: name === 'dream' ? 'dream.done' : 'digest.morning' };
    } });
    console.log('ready'); setInterval(() => {}, 1000);`;
  const owner = spawn(process.execPath, ["--input-type=module", "-e", script, "--", "--profile", "pa"],
    { stdio: ["ignore", "pipe", "inherit"] });
  t.after(async () => { if (owner.exitCode === null && owner.signalCode === null) { owner.kill(); await once(owner, "exit"); } });
  assert.match(String((await once(owner.stdout!, "data"))[0]), /ready/);
  writeFileSync(join(dir.path, "pa.pid"), String(owner.pid));
  for (const [job, event] of [["dream", "dream.done"], ["digest", "digest.morning"]]) {
    const child = spawnSync(process.execPath, [new URL("../../../bin/pa.mjs", import.meta.url).pathname, job],
      { env: { PA_RUN: dir.path, PATH: process.env.PATH }, encoding: "utf8", timeout: 1500 });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), { ok: true, status: "done", event });
  }
});

test("晨报定时与看板预告跟随实时配置", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "daily-"));
  let now = at("2026-12-02T08:30:00");
  let time: string | undefined = "08:00";
  const runs: string[] = [];
  const tick = daily(join(dir.path, "d.json"), [{ name: "digest", at: () => time, async run(date) {
    runs.push(date);
    return { ok: true, status: "done" };
  } }], () => now);
  assert.equal(tick.nextDigestAt(), "2026-12-03T08:00:00+08:00");
  now = at("2026-12-03T08:30:00");
  time = undefined;
  await tick();
  assert.deepEqual(runs, []);
  assert.equal(tick.nextDigestAt(), undefined);
  time = "08:15";
  await tick();
  assert.deepEqual(runs, ["2026-12-03"]);
  assert.equal(tick.nextDigestAt(), "2026-12-04T08:15:00+08:00");
});
