#!/usr/bin/env node
// 把旁边各模块仓库的源码收进 modules/。用法 node scripts/sync.mjs [模块所在目录]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
const root = resolve(import.meta.dirname, ".."), from = resolve(process.argv[2] ?? dirname(root));
const skip = ["node_modules", ".git", ".tmp", "reports", "research", "acceptance", "trial", "spikes", "eval", "*.db", ".env"];
for (const name of ["pa-agentmsg", "pa-mem", "pa-browser", "pa-mail", "pa-policy", "pa-agenda", "pa-sense", "pa-ui", "pa-imgateway/gateway", "pa-imgateway/feishu", "pa-imgateway/telegram", "pa-imgateway/app", "pa-voice"]) {
  if (!existsSync(join(from, name, "package.json"))) { console.log("没有", name); continue; }
  const to = join(root, "modules", name);
  mkdirSync(to, { recursive: true });
  execFileSync("rsync", ["-a", "--delete", ...skip.flatMap(s => ["--exclude", s]), join(from, name) + "/", to + "/"], { stdio: "inherit" });
}
