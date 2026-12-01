import { readFileSync, writeFileSync } from "node:fs";

export interface Job { name: string; at: string; run: (date: string) => Promise<boolean> }

const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" });

// 每天到点跑一次，关机错过就在开机后补跑，失败等半小时再试。第一次启动从明天算起。
export function daily(path: string, jobs: Job[], now = () => Date.now()) {
  let done: Record<string, string> = {};
  try { done = JSON.parse(readFileSync(path, "utf8")); } catch {}
  const busy = new Set<string>(), wait = new Map<string, number>();
  const save = () => writeFileSync(path, JSON.stringify(done));
  const parts = () => clock.format(now()).split(" ") as [string, string];
  for (const job of jobs) done[job.name] ??= parts()[0];
  save();
  return async () => {
    const [date, time] = parts();
    for (const job of jobs) {
      if (done[job.name]! >= date || time < job.at || busy.has(job.name) || (wait.get(job.name) ?? 0) > now()) continue;
      busy.add(job.name);
      try {
        if (await job.run(date)) { done[job.name] = date; save(); }
        else wait.set(job.name, now() + 1_800_000);
      } catch { wait.set(job.name, now() + 1_800_000); }
      finally { busy.delete(job.name); }
    }
  };
}
