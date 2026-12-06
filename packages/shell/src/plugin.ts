import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-agent-preset-registry";
import type {} from "@deepseek-ai/dsh-agent-default-model";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { daily, type Job, type JobResult, type PaJobs } from "./daily.ts";
import { dreamDriver, dreamSourceTools, publishDream } from "./dream.ts";
import { serveJobRequests } from "./job-requests.ts";
import { serveLogins, type LoginHost } from "./login.ts";
import { AuthorizationDeclinedError } from "@deepseek-ai/dsh-authorization";
import type {} from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-settings";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { installProviderStatus } from "./provider-status.ts";
import type {} from "@pa-agentmsg/dsh";

export type { JobName, JobResult, PaJobs } from "./daily.ts";
declare module "@deepseek-ai/cordis" {
  interface Context { paJobs: PaJobs }
}

export const name = "pa-shell";
export const inject = ["tools", "agents"];
export interface Config {
  dreamAt?: string;
  digestAt?: LiveValue<string>;
  digestEnabled?: LiveValue<boolean>;
  dreamModel?: LiveValue<string>;
  dreamExtraTools?: string[];
  dreamTokenBudget?: number;
  dreamMaxSteps?: number;
}
type LiveValue<T> = T | { get(): T | undefined };
const read = <T>(value: LiveValue<T> | undefined) =>
  typeof value === "object" && value !== null && "get" in value ? value.get() : value;

export const Config = Schema.object({
  dreamAt: Schema.string().default("00:10"), digestAt: Schema.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default("08:00").volatile(),
  digestEnabled: Schema.boolean().default(true).volatile(),
  dreamModel: Schema.string().volatile(), dreamExtraTools: Schema.array(Schema.string()).default(dreamSourceTools),
  dreamTokenBudget: Schema.number().default(0), dreamMaxSteps: Schema.natural().default(80),
});

// 只给主 PA 和信息聚合用的工具，coding agent 看不到。浏览器助理自己限制。
const paOnly = ["im_send", "send", "raise", "open_topic", "read_topic", "update_card", "watch", "browser", "coding", "calendar", "todo",
  "memory_feedback", "mail_search", "mail_read", "mail_draft", "mail_send", ...dreamSourceTools];

export function apply(ctx: Context, config: Config = {}): void {
  ctx.inject(["settings"], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
  installProviderStatus(ctx);
  const own = (agent: Agent) => ["pa-main", "pa-info"].includes(String(agent.session.id));
  const isBrowser = (agent: Agent) => ctx.get("agentPresets")?.composedPreset(agent.ctx) === "browser";
  const pa = (agent: Agent) => own(agent) || isBrowser(agent);
  ctx.on("agent/created", function ({ agent }) {
    if (pa(agent) || ctx.get("agentPresets")?.composedPreset(agent.ctx) === "dream") return undefined;
    const deny = [...paOnly, "pa_read"].filter(tool => ctx.tools.get(tool));
    if (deny.length) agent.ctx.tools.restrict({ deny });
    return undefined;
  });

  // 主 PA、信息聚合和它们的子助理每轮开头知道现在几点
  const clock = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "full", timeStyle: "short" });
  ctx.on("agent/pre-step", async ({ agent, step }, next) => {
    const decision = await next();
    if (step !== 1 || decision.kind !== "enter" || !decision.messages.length || !pa(agent)) return decision;
    const main = String(agent.session.id) === "pa-main" && ctx.tools.get("im_send");
    const text = `现在是北京时间 ${clock.format(Date.now())}${main ? "。给用户的话用 im_send 发，正文用户看不到" : ""}`;
    return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: "text", text: `<system-reminder>${text}</system-reminder>` }],
      source: { kind: "time-context", form: "snapshot", sections: [{ name: "time-context", text }] } as never })] };
  });

  const data = process.env.PA_DATA_DIR!;
  const shutdown = new AbortController();
  const drive = () => dreamDriver(ctx, {
    model: read(config.dreamModel) ?? "", extraTools: config.dreamExtraTools ?? dreamSourceTools, tokenBudget: config.dreamTokenBudget ?? 0,
    maxSteps: config.dreamMaxSteps ?? 80,
  }, shutdown.signal);
  let dreaming: Promise<JobResult> | undefined;
  const unavailable = { status: "unavailable", ok: false } as const;
  const jobs: Job[] = [
    { name: "dream", at: config.dreamAt ?? "00:10", run: async (date: string) => {
      const bus = ctx.get("paAgentmsg");
      const night = ctx.get("paMemoryDream");
      if (!bus || !night) return unavailable;
      const pending = (async (): Promise<JobResult> => {
        const result = await night.run(date, drive());
        if (shutdown.signal.aborted) return unavailable;
        const ok = await publishDream(bus, date, result);
        const event = ok ? `dream.${result.status}` : undefined;
        return { status: ok ? result.status : "failed", ok, event,
          ...(result.status === "done" ? { newFacts: result.note.added.map(f => ({ id: f.factId, text: f.text })) } : {}) };
      })();
      dreaming = pending;
      return pending.finally(() => { if (dreaming === pending) dreaming = undefined; });
    } },
    { name: "digest", at: () => read(config.digestEnabled) === false ? undefined : read(config.digestAt) ?? "08:00", run: async (date: string) => {
      const bus = ctx.get("paAgentmsg");
      if (!bus) return unavailable;
      await dreaming;
      if (shutdown.signal.aborted) return unavailable;
      const r = await bus.publish({ id: `info-digest:${date}`, kind: "digest.morning", source: "pa-shell", occurredAt: new Date().toISOString(),
        asked: false, summary: `请发 ${date} 的晨报，先向 info 取待看，收到答复后再发。`, refs: [], trust: "system" });
      const ok = r.accepted || r.duplicate;
      return { status: ok ? "done" : "failed", ok, event: ok ? "digest.morning" : undefined };
    } },
  ];
  const tick = daily(join(data, "daily.json"), jobs);
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  ctx.on("loader/volatile-update", changed);
  ctx.provide("paJobs", { run: tick.run, nextDigestAt: tick.nextDigestAt, onChange(cb) {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
  } });
  const stopRequests = serveJobRequests(data, tick);
  // pa login：终端经本地套接字发起 DSH 的模型服务商登录，凭据由 DSH 自己存。
  const loginHost = (): LoginHost | undefined => {
    const auth = ctx.get("authorization"), credentials = ctx.get("credentials");
    if (!auth || !credentials) return undefined;
    return {
      flows: () => auth.list(),
      signedIn: async key => (await credentials.describeRecord(key as never)).configured,
      begin: request => auth.begin(request as never),
      logout: key => credentials.deleteRecord(key as never),
      declined: () => new AuthorizationDeclinedError(),
    };
  };
  const stopLogins = serveLogins(data, loginHost);
  const timer = setInterval(() => void tick(), 30_000).unref();
  ctx.effect(() => () => { clearInterval(timer); stopRequests(); stopLogins(); shutdown.abort(); }, "pa-shell daily");
}
