import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent-preset-registry";
import type {} from "@deepseek-ai/dsh-token-meter";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import type { DreamAgentRun } from "@pa-mem/dsh";
import type { DreamNote, MorningMemoryDigest } from "@pa-mem/core";
import type { PaAgentmsg } from "@pa-agentmsg/dsh";
import type {} from "@pa-agenda/dsh";
import { defineTool } from "@deepseek-ai/dsh-tools";

const dreamTools = ["daylog_overview", "daylog_turn", "daylog_result", "history_search", "memory_search", "memory_history", "negatives", "memory_propose", "dream_note", "dream_finish"];
export const dreamSourceTools = ["source_list", "source_search", "source_read"];

type NightResult = { status: "done"; note: DreamNote; digest?: MorningMemoryDigest | null } | { status: "failed" };

export async function publishDream(bus: Pick<PaAgentmsg, "publish" | "publishWeeklyStats">, date: string, result: NightResult) {
  bus.publishWeeklyStats(date);
  const event = { source: "pa-shell", occurredAt: new Date().toISOString(), asked: false, trust: "system" as const };
  if (result.status === "failed") {
    const ack = await bus.publish({ ...event, id: `dream:${date}:failed`, kind: "dream.failed",
      summary: "夜里的记忆整理没跑完。", refs: [] });
    return ack.accepted || ack.duplicate;
  }
  const { followups, ...note } = result.note;
  const digest = result.digest?.items.map(item => `[${item.factId}] ${item.text}`);
  const ack = await bus.publish({ ...event, id: `dream:${date}:done`, kind: "dream.done",
    summary: "夜里的记忆整理好了。", refs: [], data: { note, ...(digest?.length ? { digest } : {}) } });
  if (!ack.accepted && !ack.duplicate) return false;
  if (followups?.length) {
    const handoff = await bus.publish({ ...event, id: `dream:${date}:followups`, kind: "dream.followups",
      summary: "昨晚整理发现了这些可能需要用户跟进的事。", data: { followups },
      refs: [...new Set(followups.flatMap(item => item.refs))] });
    if (!handoff.accepted && !handoff.duplicate) return false;
  }
  return true;
}
const string = { type: "string" } as const;
const required = { ...string, required: true } as const;
const output = { schema: string, render: (_: unknown, text: string) => [{ type: "text" as const, text }] };

function mountAgenda(ctx: Context) {
  const agenda = ctx.get("paAgenda");
  if (!agenda) return;
  const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: agenda.timeZone, dateStyle: "short", timeStyle: "short" });
  const time = (at?: string) => !at || at.length === 10 ? at : clock.format(Date.parse(at));
  const calendar = defineTool({
    name: "calendar", description: "查看一段时间的日程。起点包含、终点不含，用日期或带时区的 ISO 时间。",
    parameters: { from: required, to: required },
    output,
    async execute({ from, to }) {
      return agenda.events({ from, to }).map(e => [
        `${e.id} ${e.title}`, time(e.start), time(e.end) && `至 ${time(e.end)}`, e.location, e.notes,
      ].filter(Boolean).join(" · ")).join("\n") || "这段时间没有日程。";
    },
  });
  const todo = defineTool({
    name: "todo", description: "查看待办；可同时查看已完成的条目及其完成时间。",
    parameters: { includeDone: { type: "boolean" } },
    output,
    async execute({ includeDone }) {
      return agenda.todos({ includeDone }).map(t => [
        `${t.id} ${t.title}`, t.due && `截止 ${time(t.due)}`, t.done ? "已完成" : "未完成",
        t.doneAt && `完成于 ${time(t.doneAt)}`, t.notes,
      ].filter(Boolean).join(" · ")).join("\n") || "没有待办。";
    },
  });
  ctx.tools.register(Object.assign(calendar, { readOnly: true }));
  ctx.tools.register(Object.assign(todo, { readOnly: true }));
}

export function dreamDriver(ctx: Context, config: { model: string; extraTools: string[]; tokenBudget: number; maxSteps: number },
  shutdown: AbortSignal) {
  return async (run: DreamAgentRun) => {
    const [provider, ...modelParts] = config.model.split("/");
    const model = modelParts.join("/");
    if (!provider || !model) throw new Error("请将 PA_DREAM_MODEL 设为 provider/model。");
    const presets = ctx.get("agentPresets");
    if (!presets) throw new Error("夜间整理预设未加载。");
    const signal = AbortSignal.any([run.signal, shutdown]);
    const maxTokens = 4096;
    const handle = await ctx.agents.create({
      sessionId: SessionId(`pa-dream-${run.date}-${randomUUID()}`),
      meta: { cwd: process.env.PA_WORKSPACE, origin: "subagent", agentPreset: "dream" },
      agentOptions: { provider, model, maxTokens },
      signal,
      async setup(scope, agent) {
        await presets.mount(scope, "dream");
        run.bind(agent.session.id);
        scope.tools.restrict({ allow: [...dreamTools, ...config.extraTools] });
        ctx.get("paAgentmsg")?.mountDreamSurfacing(scope, run.date);
        ctx.get("paAgentmsg")?.mountDreamCards(scope);
        if (config.extraTools.includes("calendar") || config.extraTools.includes("todo")) mountAgenda(scope);
        let used = 0, reported = 0, priorEstimate = 0;
        let warned = false;
        scope.on("agent/pre-step", async ({ step }, next) => {
          if (run.finished) return { kind: "reject" };
          const measured = run.usedTokens - reported;
          used += measured || priorEstimate;
          reported = run.usedTokens;
          const surface = ctx.get("tokenMeter")?.measure(agent.session).surfaceTokens ?? 0;
          // Reserve prompt/tool overhead and the full output allowance before admitting a request.
          const estimate = surface + 6000 + maxTokens;
          // tokenBudget <= 0 means no token cap; the step and time limits still stop a runaway run.
          const remaining = config.tokenBudget > 0 ? config.tokenBudget - used : Infinity;
          if (step > config.maxSteps || estimate > remaining) return { kind: "reject" };
          priorEstimate = estimate;
          const decision = await next();
          if (decision.kind !== "enter" || warned
            || (step < config.maxSteps - 3 && remaining >= estimate * 3 && run.remainingMs >= 60_000)) return decision;
          warned = true;
          const message = createUserMessage({ content: [{ type: "text",
            text: "本轮额度快到了。先用 dream_note 写整理记录，再单独调用 dream_finish。剩余原文下次续读。",
          }], source: { kind: "user" } });
          return { ...decision, messages: [...decision.messages, message] };
        });
        // The legacy fallback handles request failure. A retry would also consume this night's budget.
        scope.on("agent/request-error", async () => undefined, { prepend: true });
      },
    });
    const { agent } = handle;
    const abort = () => agent.cancel({ kind: "hook", reason: "夜间整理时间已到" });
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      const rules = ctx.get("paAgentmsg")?.attentionRules();
      const opening = `今晚笔记日期是 ${run.date}。先用 daylog_overview 看昨晚和此前没看完的日志目录。`;
      agent.followup(createUserMessage({ content: [{ type: "text",
        text: rules ? `${opening}\n用户交代过的信息筛选规则：\n${rules}` : opening,
      }], source: { kind: "user" } }));
      await agent.whenIdle();
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", abort);
      await handle.dispose();
    }
  };
}
