import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import LlmRuntime, { LlmAdapter, ToolCallId, type StreamChunk } from "@deepseek-ai/dsh-llm";
import SessionStore from "@deepseek-ai/dsh-session";
import SessionProjections from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import * as nativeExecutor from "@deepseek-ai/dsh-tool-executor-native";
import Tools from "@deepseek-ai/dsh-tools";
import { createAgenda } from "@pa-agenda/core";
import { createCore } from "@pa-agentmsg/core";
import { PaMemory } from "@pa-mem/core";
import * as memoryPlugin from "@pa-mem/dsh";
import * as sensePlugin from "@pa-sense/dsh";
import { mountDreamSurfacing } from "../../../modules/pa-agentmsg/packages/dsh/src/reaction.ts";
import { mountDreamCards } from "../../../modules/pa-agentmsg/packages/dsh/src/review.ts";
import { dreamDriver, dreamSourceTools, publishDream } from "../src/dream.ts";

test("夜间助理核对日程与来源，跟进只给 info，周报只给主 PA 一次", { timeout: 5000 }, async t => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "pa-dream-sense-"));
  const date = "2026-11-30", at = "2026-11-29T09:00:00+08:00";
  const ref = "fixture:1";
  const quote = "工坊长期把量规放在\n绿色柜子第三格。";
  const neighbor = "附近条目的原话只属于它自己。";
  const followups = [{ text: "你答应周五核对量规清单。", due: "2026-12-04T16:00:00+08:00", refs: [ref] }];
  const dbPath = join(tmp.path, "memory.sqlite");
  t.mock.method(globalThis, "fetch", () => assert.fail("本测试只用假模型，禁止网络请求"));
  const core = createCore({ dbPath: ":memory:", agents: [
    { id: "main", name: "主 PA", main: true, subscribes: ["dream.*"] },
    { id: "info", name: "注意力中枢", subscribes: ["dream.followups"] },
  ], transport: { status: () => "idle", wake() {}, sendUser() {} }, limits: { mergeWindowMs: 0 } });
  const zone = process.env.TZ || "Asia/Shanghai";
  const agenda = createAgenda({ dbPath: ":memory:", timeZone: zone });
  const appointment = agenda.service.addEvent({ title: "量规验收", start: "2026-11-30T16:30:00+08:00" });
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" });
  const repeated = `${clock.format(Date.parse(appointment.start))} 量规验收`;
  const oldReminder = "s-fixture";
  core.recordSurfacing({
    id: oldReminder, at: Date.parse(at), cause: "reminder", text: "记得核对量规。",
    reason: "到点复查", causeMessageId: "m-fixture", cardIds: [], refs: [ref],
  });
  const stale = core.openTopic("main", { goal: "2026-11-29 晨报待看" }).topic;
  const ctx = new Context();
  try {
    for (const plugin of [SessionProjections, AgentRegistry, SessionStore, LlmRuntime, SystemPrompt, Tools, nativeExecutor, AgentLoop]) {
      await ctx.plugin(plugin).await();
    }
    ctx.provide("agentPresets", { async mount() {}, composedPreset: () => "dream" } as unknown as Context["agentPresets"]);
    ctx.provide("paAgentmsg", {
      attentionRules: core.attentionRules,
      mountDreamSurfacing: (scope, day) => mountDreamSurfacing(scope, core, day),
      mountDreamCards: scope => mountDreamCards(scope, core),
    } as Context["paAgentmsg"]);
    ctx.provide("paAgenda", agenda.service);
    await ctx.plugin(sensePlugin, { dataDir: tmp.path }).await();
    ctx.paSense.register({
      id: "fixture", label: "测试来源", capabilities: { push: false, days: false, search: false, read: true },
      start(sink) { sink.state({ status: "connected" }); },
      stop() {},
      read(requested) {
        assert.equal(requested, ref);
        return [{ ref, at, kind: "fixture", text: quote }, { ref: "fixture:2", at, kind: "fixture", text: neighbor }];
      },
    });
    const oldKey = process.env.PA_CHAT_API_KEY;
    try {
      process.env.PA_CHAT_API_KEY = "test";
      await ctx.plugin(memoryPlugin, {
        dbPath, dayLogDir: join(tmp.path, "daylog"), dayLog: { keepDays: 0, maxMB: 0 },
        autoRecall: false, guide: false, persona: false, feedback: false, staging: false, recallKinds: [],
        mainSessionId: "pa-main", maxStaticEntities: 400, limit: 5,
        chatProvider: "openai", chatUrl: "http://127.0.0.1:1", embedUrl: "http://127.0.0.1:1", rerankUrl: "http://127.0.0.1:1",
      }).await();
    } finally {
      if (oldKey === undefined) delete process.env.PA_CHAT_API_KEY;
      else process.env.PA_CHAT_API_KEY = oldKey;
    }
    const calls = [
      ["source_read", { ref, around: 1 }],
      ["memory_propose", { op: "add", text: neighbor, evidence: [{ ref, quote: neighbor }] }],
      ["memory_propose", { op: "add", text: "工坊长期把量规放在绿色柜子第三格。", evidence: [{ ref, quote }] }],
      ["source_search", { source: "calendar", query: appointment.title }],
      ["memory_propose", { op: "add", text: repeated, evidence: [{ ref: `calendar:${appointment.id}`, quote: appointment.title }] }],
      ["surfacing_yesterday", {}],
      ["surfacing_mark", { id: oldReminder, outcome: "neutral", evidence: "暂无回应", ref: oldReminder }],
      ["cards_review", {}],
      ["card_close", { topic: stale, reason: "11-29 晨报已发出。" }],
      ["dream_note", { followups }],
      ["dream_finish", {}],
    ] as const;
    let step = 0;
    class ScriptedModel extends LlmAdapter {
      async *stream(): AsyncIterable<StreamChunk> {
        const [name, args] = calls[step++];
        yield { type: "block-start", index: 0, blockType: "tool-call" };
        yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`tool-${step}`), name, arguments: JSON.stringify(args) } };
        yield { type: "finish", reason: { kind: "tool-calls" } };
      }
    }
    ctx.llm.registerAdapter(["fake"], new ScriptedModel());
    const toolResults: string[] = [];
    ctx.on("session/event", (_session, event) => {
      if (event.type === "tool/result") toolResults.push(event.data.message.content
        .flatMap(block => block.type === "text" ? [block.text] : []).join("\n"));
    });
    const result = await ctx.paMemoryDream.run(date, dreamDriver(ctx, {
      model: "fake/scripted", extraTools: dreamSourceTools, tokenBudget: 0, maxSteps: 12,
    }, new AbortController().signal));
    assert.equal(result.status, "done");
    assert.match(toolResults[1], /^未接受/);
    assert.match(toolResults[2], /^已接受/);
    assert.match(toolResults[3], /量规验收/);
    assert.match(toolResults[4], /日程或待办已有这一时间和标题/);
    assert.match(toolResults[5], /记得核对量规/);
    assert.equal(toolResults[6], "已记录反应。");
    assert.equal(core.yesterdaySurfacings(date)[0]?.outcome, "neutral");
    assert.match(toolResults[7], /2026-11-29 晨报待看/);
    assert.equal(toolResults[8], `${stale} 已结束。`);
    assert.deepEqual(core.reviewCards(), []);
    const memory = new PaMemory({ dbPath });
    try {
      assert.deepEqual(memory.getDreamNote(date)?.followups, followups);
      assert.deepEqual(memory.listActiveFacts().map(fact => fact.provenance.ref), [ref]);
    } finally { memory.close(); }
    assert.equal(await publishDream(core, date, result), true);
    assert.equal(await publishDream(core, date, result), true);
    const take = { turn: 1, step: 1, token: true };
    const main = core.take("main", take);
    assert.match(main?.text ?? "", /【上周】[\s\S]*中性 1/);
    assert.deepEqual(main?.messageIds, []);
    assert.equal(core.take("main", { ...take, turn: 2 }), null);
    const inbox = core.take("info", take);
    assert.equal(inbox?.messageIds.length, 1);
    assert.match(inbox.text, /你答应周五核对量规清单/);
    const event = core.message(inbox.messageIds[0]);
    assert.deepEqual(event?.refs, [ref]);
    assert.deepEqual(JSON.parse(event!.body.split("\n").at(-1)!), { followups });
    assert.equal(await publishDream(core, "2026-12-08", { status: "failed" }), true);
    assert.match(core.take("main", { ...take, turn: 3 })?.text ?? "", /【上周】\n2026-11-30 至 2026-12-06/);
    assert.equal(await publishDream(core, "2026-12-09", { status: "failed" }), true);
    assert.equal(core.take("main", { ...take, turn: 4 }), null);
  } finally {
    await ctx.fiber.dispose();
    agenda.close();
    await core.close();
  }
});
