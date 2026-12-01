import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-agent-preset-registry";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { daily } from "./daily.ts";

export const name = "pa-shell";
export const inject = ["tools", "agents"];
export interface Config { dreamAt?: string; digestAt?: string }
export const Config: Schema<Config> = Schema.object({ dreamAt: Schema.string().default("00:10"), digestAt: Schema.string().default("08:00") });

// 只给主 PA 和信息聚合用的工具，coding agent 看不到。浏览器助理自己限制。
const paOnly = ["im_send", "send", "raise", "open_topic", "read_topic", "update_card", "watch", "browser", "calendar", "todo",
  "memory_feedback", "mail_search", "mail_read", "mail_draft", "mail_send"];

export function apply(ctx: Context, config: Config = {}): void {
  const logger = ctx.logger(name);
  const own = (agent: Agent) => ["pa-main", "pa-info"].includes(String(agent.session.id));
  const isBrowser = (agent: Agent) => ctx.get("agentPresets")?.composedPreset(agent.ctx) === "browser";
  const pa = (agent: Agent) => own(agent) || isBrowser(agent);
  ctx.on("agent/created", function ({ agent }) {
    if (pa(agent)) return;
    const deny = [...paOnly, "pa_read"].filter(tool => ctx.tools.get(tool));
    if (deny.length) agent.ctx.tools.restrict({ deny });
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
  const jobs = [
    { name: "dream", at: config.dreamAt ?? "00:10", run: () => new Promise<boolean>(resolve => {
      const bin = (n: string) => join(import.meta.dirname, "../../../node_modules/.bin", n);
      const child = spawn(bin("pa-agentmsg"), ["run", "--kind", "dream", "--", bin("pa-mem-dream"), join(data, "pa-mem")], { stdio: ["ignore", "ignore", "pipe"] });
      let error = "";
      child.stderr.on("data", b => { error = (error + b).slice(-400); });
      child.once("error", () => resolve(false));
      child.once("close", code => { if (code) logger.warn(`夜间整理没跑完。${error}`); resolve(!code); });
    }) },
    { name: "digest", at: config.digestAt ?? "08:00", run: async (date: string) => {
      const bus = ctx.get("paAgentmsg") as { publish(e: object): Promise<{ accepted: boolean; duplicate: boolean }> } | undefined;
      if (!bus) return false;
      const r = await bus.publish({ id: `info-digest:${date}`, kind: "digest.morning", source: "pa-shell", occurredAt: new Date().toISOString(), asked: false, summary: "请整理待看。", refs: [], trust: "system" });
      return r.accepted || r.duplicate;
    } },
  ];
  const tick = daily(join(data, "daily.json"), jobs);
  const timer = setInterval(() => void tick(), 30_000).unref();
  ctx.effect(() => () => clearInterval(timer), "pa-shell daily");
}
