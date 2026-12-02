import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isJobName, type JobName, type JobResult, type PaJobs } from "./daily.ts";

function directory(data: string) {
  const dir = join(data, "job-requests");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function write(path: string, value: object) {
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

export function serveJobRequests(data: string, jobs: PaJobs, pid = process.pid, interval = 300) {
  const dir = directory(data);
  const active = new Set<string>();
  const timer = setInterval(() => {
    for (const name of readdirSync(dir)) {
      if (!/^[0-9a-f-]{36}\.request$/.test(name) || active.has(name)) continue;
      const file = join(dir, name), base = file.slice(0, -".request".length);
      const result = base + ".result";
      if (existsSync(result)) continue;
      try {
        const request = JSON.parse(readFileSync(file, "utf8"));
        if (request.pid !== pid || !isJobName(request.name)) continue;
        write(base + ".started", { pid });
        active.add(name);
        void jobs.run(request.name).then(value => {
          if (existsSync(file)) write(result, value);
        }).catch(() => {}).finally(() => active.delete(name));
      } catch { /* A stopped client may remove its request between listing and reading. */ }
    }
  }, interval).unref();
  return () => clearInterval(timer);
}

export async function requestJob(data: string, pid: number, name: JobName, alive: () => boolean, timeout = 65 * 60_000): Promise<JobResult> {
  const base = join(directory(data), randomUUID());
  const request = base + ".request", started = base + ".started", result = base + ".result";
  write(request, { pid, name });
  try {
    const deadline = Date.now() + timeout;
    const admission = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (existsSync(result)) return JSON.parse(readFileSync(result, "utf8"));
      if (!alive()) throw new Error("PA 没在运行。");
      if (Date.now() >= admission && !existsSync(started)) throw new Error("找不到运行中的 PA 任务服务。");
      await delay(500);
    }
    throw new Error("等待 PA 任务结果超时。");
  } finally {
    for (const path of [request, started, result]) if (existsSync(path)) unlinkSync(path);
  }
}
