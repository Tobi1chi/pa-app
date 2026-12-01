import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { daily } from "../src/daily.ts";

const at = (s: string) => Date.parse(s + "+08:00");
test("到点跑一次，错过补跑，失败半小时后再试", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "daily-")), "d.json");
  let now = at("2026-12-01T09:00:00"), ran: string[] = [], ok = true;
  const make = () => daily(path, [{ name: "a", at: "08:00", run: async d => { ran.push(d); return ok; } }], () => now);
  let tick = make();
  await tick(); assert.deepEqual(ran, []);
  now = at("2026-12-02T07:59:00"); await tick(); assert.deepEqual(ran, []);
  now = at("2026-12-02T08:00:00"); await tick(); await tick(); assert.deepEqual(ran, ["2026-12-02"]);
  now = at("2026-12-04T22:00:00"); ok = false; tick = make();
  await tick(); await tick(); assert.equal(ran.length, 2);
  ok = true; now += 1_800_001; await tick(); await tick(); assert.equal(ran.length, 3);
});
