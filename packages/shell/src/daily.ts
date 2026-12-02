import { readFileSync, writeFileSync } from "node:fs";

export type JobName = "dream" | "digest";
export interface JobResult {
  status: "done" | "failed" | "unavailable" | "busy";
  ok: boolean;
  event?: string;
  newFacts?: { id: string; text: string }[];
}
export interface Job { name: JobName; at: string; run: (date: string) => Promise<JobResult> }
export interface PaJobs { run(name: JobName, date?: string): Promise<JobResult> }

const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });
const parts = (now: number) => clock.format(now).split(" ") as [string, string];
export const isJobName = (name: unknown): name is JobName => name === "dream" || name === "digest";
function validDate(date: string) {
  const at = Date.parse(date + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date;
}

// 每天到点跑一次，关机错过就在开机后补跑，失败等半小时再试。第一次启动从明天算起。
export function daily(path: string, jobs: Job[], now = () => Date.now()) {
  let done: Record<string, string> = {};
  try { done = JSON.parse(readFileSync(path, "utf8")); } catch {}
  const busy = new Map<JobName, { date: string; pending: Promise<JobResult> }>();
  const wait = new Map<JobName, number>();
  const save = () => writeFileSync(path, JSON.stringify(done));
  for (const job of jobs) done[job.name] ??= parts(now())[0];
  save();
  async function run(name: JobName, date = parts(now())[0]): Promise<JobResult> {
    const job = jobs.find(j => j.name === name);
    if (!job || !validDate(date)) return { status: "unavailable", ok: false };
    const active = busy.get(name);
    if (active) return active.date === date ? active.pending : { status: "busy", ok: false };
    const pending = Promise.resolve().then(async () => {
      try {
        const result = await job.run(date);
        if (result.ok && date <= parts(now())[0]) {
          if (done[name]! < date) { done[name] = date; save(); }
          wait.delete(name);
        } else if (!result.ok && date === parts(now())[0]) wait.set(name, now() + 1_800_000);
        return result;
      } catch {
        if (date === parts(now())[0]) wait.set(name, now() + 1_800_000);
        return { status: "failed", ok: false } as const;
      } finally { busy.delete(name); }
    });
    busy.set(name, { date, pending });
    return pending;
  }
  async function tick() {
    const [date, time] = parts(now());
    for (const job of jobs) {
      if (done[job.name]! >= date || time < job.at || (wait.get(job.name) ?? 0) > now()) continue;
      await run(job.name, date);
    }
  }
  return Object.assign(tick, { run });
}
