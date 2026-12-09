#!/usr/bin/env node
// pa start | stop | restart | status | url | logs | doctor | browser | autostart | pair <码> | login [服务商] | logout <服务商> | mail … | sense status | dream | digest
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { requestJob } from "../packages/shell/src/job-requests.ts";
import { consoleTerminal, requestLogin } from "../packages/shell/src/login.ts";
const root = resolve(import.meta.dirname, ".."), run = resolve(process.env.PA_RUN ?? join(root, "run"));
const home = join(run, "home"), data = join(run, "data"), profile = join(home, "profiles/pa"), pidFile = join(run, "pa.pid"), log = join(run, "pa.log");
const [cmd = "status", ...rest] = process.argv.slice(2);
const bin = name => join(root, "node_modules/.bin", name);
// Module CLIs are plain .js files whose exec bit can get lost in packaging, so run them through node.
const cli = (name, args, opts) => {
  const r = spawnSync(process.execPath, [bin(name), ...args], opts);
  if (r.error) console.error(`${name} 没跑起来：${r.error.message}`);
  return r.status ?? 1;
};

// 主 PA 的口吻：运行目录下的 persona.md（或 PA_PERSONA_FILE 指的文件），没有就用默认口吻。
const readPersona = file => existsSync(file) ? readFileSync(file, "utf8").trim() : "";

function env() {
  const out = { ...process.env }, file = process.env.PA_ENV ?? join(root, ".env");
  if (existsSync(file)) {
    chmodSync(file, 0o600);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[2]) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const flash = "deepseek-official/deepseek-flash", terra = "openai/gpt-6.1-terra";
  const proxy = out.https_proxy || out.HTTPS_PROXY;
  const local = [out.PA_EMBED_URL, out.PA_RERANK_URL].filter(Boolean).map(u => new URL(u).hostname); // 本地模型不走代理
  const fallback = out.DEEPSEEK_API_KEY ? flash : terra;
  const models = {
    PA_MAIN_MODEL: out.PA_MAIN_MODEL || fallback, PA_BROWSER_MODEL: out.PA_BROWSER_MODEL || (out.OPENAI_API_KEY ? terra : flash),
    PA_CODING_MODEL: out.PA_CODING_MODEL || (out.OPENAI_API_KEY ? terra : flash),
    PA_INFO_MODEL: out.PA_INFO_MODEL || fallback, PA_DREAM_MODEL: out.PA_DREAM_MODEL || fallback,
  };
  // 模型写成「服务商/模型」。除 DeepSeek 直连和带 key 的 openai 外，其余服务商都走 pi-ai 的目录路由，
  // 凭据用 pa login 登录（比如 openai-codex 走 ChatGPT 订阅）。PA_PI_PROVIDERS 可以再额外开几条。
  const routes = [...Object.values(models).map(m => m.split("/")[0]), ...(out.PA_PI_PROVIDERS ?? "").split(",")]
    .map(id => id.trim()).filter(id => id && id !== "deepseek-official" && !(id === "openai" && out.OPENAI_API_KEY));
  return {
    ...out, TZ: "Asia/Shanghai", DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1",
    ...(proxy ? { https_proxy: proxy, NODE_USE_ENV_PROXY: "1", no_proxy: [...new Set([out.no_proxy || "127.0.0.1,localhost,api.deepseek.com", ...local])].join(",") } : {}),
    PA_DATA_DIR: data, PA_WORKSPACE: join(data, "workspace"), PA_PAIR_COMMAND: `${join(root, "bin/pa")} pair`, PA_MAIL_DIR: join(data, "pa-mail"),
    PA_MEMORY_DB: join(data, "pa-mem/mem.db"), PA_DAYLOG_DIR: join(data, "pa-mem/daylog"),
    PA_RECENT_DIALOGUE_READERS: "pa-info",
    PA_PERSONA: readPersona(out.PA_PERSONA_FILE ?? join(run, "persona.md")),
    ...models, PA_PI_ROUTES: [...new Set(routes)].join(","),
    PA_CHAT_PROVIDER: "openai", PA_CHAT_MODEL: out.PA_CHAT_MODEL || "deepseek-flash",
    PA_CHAT_URL: out.PA_CHAT_URL || "https://api.deepseek.com/chat/completions",
    PA_CHAT_API_KEY: out.PA_CHAT_API_KEY || out.DEEPSEEK_API_KEY || "",
  };
}
const bundles = ["@pa-mem/dsh", "@pa-agentmsg/dsh", "@pa-imgateway/dsh", "@pa-imgateway/feishu", "@pa-imgateway/telegram", "@pa-imgateway/app", "@pa-voice/dsh", "@pa-browser/dsh", "@pa-sense/dsh", "@pa-mail/dsh", "@pa-policy/dsh", "@pa-agenda/dsh", "@pa-ui/dsh", "@pa-app/shell"];
function setup() {
  const nm = join(profile, "node_modules"), target = join(root, "node_modules");
  const nmStat = lstatSync(nm, { throwIfNoEntry: false });
  if (nmStat && !nmStat.isSymbolicLink()) {
    console.error(`${nm} 已存在且不是软链接。请先移走或删除它，再重试。`);
    process.exit(1);
  }
  for (const d of [profile, join(data, "pa-mem"), join(data, "pa-mail"), join(data, "workspace")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const channel = name => existsSync(join(data, "pa-imgateway", name, "config.json"));
  const voiceProvider = env().PA_VOICE_PROVIDER;
  const off = new Set((process.env.PA_OFF ?? "").split(",").filter(Boolean));
  const use = bundles.filter(b => existsSync(join(root, "node_modules", b)) && !off.has(b)
    && (!["@pa-imgateway/feishu", "@pa-imgateway/telegram", "@pa-imgateway/app"].includes(b) || channel(b.split("/")[1]))
    && (b !== "@pa-voice/dsh" || voiceProvider));
  if (process.env.PA_TEST_BUNDLE) use.push(process.env.PA_TEST_BUNDLE);
  writeFileSync(join(profile, "package.json"), JSON.stringify({ name: "pa", private: true, dependencies: {}, dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", ...use] } } }, null, 2));
  writeFileSync(join(profile, "cordis.yml"), "[]\n");
  // 发行配置 profile/cordis.patch.yml 由 @pa-app/shell 作为 bundle 层加载；profile 自己的 patch 是用户层，
  // 网页设置写在这里，启动不再覆盖。旧版把发行配置整份复制进来，认出来就换成空用户层。
  const userPatch = join(profile, "cordis.patch.yml");
  if (!existsSync(userPatch) || readFileSync(userPatch, "utf8").startsWith("# PA 组装。")) writeFileSync(userPatch, "# 网页设置写在这里，覆盖发行配置。\n[]\n");
  if (nmStat?.isSymbolicLink()) {
    const same = existsSync(nm) && existsSync(target)
      ? realpathSync(nm) === realpathSync(target)
      : resolve(profile, readlinkSync(nm)) === target;
    if (!same) {
      unlinkSync(nm);
      symlinkSync(target, nm);
    }
  } else {
    symlinkSync(target, nm);
  }
  if (!existsSync(join(root, ".env")) && !process.env.PA_ENV) copyFileSync(join(root, "env.example"), join(root, ".env"));
  return use;
}
// 机器重启后 pid 可能已是别的进程，核对命令行
const alive = () => { try { const pid = Number(readFileSync(pidFile, "utf8")); return /--profile pa\b/.test(spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout) ? pid : 0; } catch { return 0; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 打印的网址带一次性口令，只从日志最后一次启动里取
const url = () => existsSync(log) ? /dsh web: (\S+)/.exec(readFileSync(log, "utf8").split("=== start").at(-1))?.[1] : undefined;
async function start() {
  if (alive()) return console.log("已经在运行", url() ?? "");
  if (!existsSync(bin("dsh"))) {
    console.error(`找不到 ${bin("dsh")}。请在 ${root} 运行 npm install --ignore-scripts && npm run build，再重试。`);
    process.exit(1);
  }
  const use = setup(), e = env();
  if (!e.DEEPSEEK_API_KEY && !e.OPENAI_API_KEY) { console.error(`先在 ${join(root, ".env")} 里填 DEEPSEEK_API_KEY`); process.exit(1); }
  const fd = openSync(log, "a", 0o600);
  writeFileSync(fd, `=== start ${new Date().toISOString()}\n`);
  const child = spawn(bin("dsh"), ["--profile", "pa", "--no-open", "--port", e.PA_PORT || "8765", ...rest], { cwd: join(data, "workspace"), env: e, detached: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  child.once("error", error => { console.error(`DSH 启动失败：${error.message}`); process.exit(1); });
  if (child.pid === undefined) return;
  child.unref(); writeFileSync(pidFile, String(child.pid));
  for (let i = 0; i < 120; i++) { await sleep(500); if (url()) break; if (!alive()) break; }
  if (!alive() || !url()) { console.error("没起来，看", log); process.exit(1); }
  console.log("模块", use.map(u => u.replace(/^@(pa-)?/, "").replace(/\/dsh$/, "")).join("、"));
  console.log("打开", url());
}
async function stop() {
  const pid = alive();
  if (!pid) { rmSync(pidFile, { force: true }); return console.log("没在运行"); }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 40 && alive(); i++) await sleep(250);
  if (alive()) process.kill(pid, "SIGKILL");
  rmSync(pidFile, { force: true }); console.log("已停");
}
async function doctor() {
  if (!process.env.PA_DOCTOR) process.exit(spawnSync(process.execPath, [process.argv[1], "doctor"], { env: { ...env(), PA_DOCTOR: "1", PA_RUN: run }, stdio: "inherit" }).status ?? 1); // 让代理设置生效
  const e = env(), say = (ok, what, hint = "") => console.log(`${ok ? "好" : "缺"}  ${what}${ok || !hint ? "" : `。${hint}`}`);
  const post = async (url, body, headers = {}) => { try { return (await fetch(url, { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })).status; } catch (x) { return String(x.cause?.code ?? x.name); } };
  say(e.DEEPSEEK_API_KEY, "DeepSeek key", `填到 ${join(root, ".env")}`);
  if (e.DEEPSEEK_API_KEY) { const r = await post(e.PA_CHAT_URL, { model: e.PA_CHAT_MODEL, max_tokens: 1, messages: [{ role: "user", content: "hi" }] }, { authorization: `Bearer ${e.PA_CHAT_API_KEY}` }); say(r === 200, `DeepSeek 能连上`, `返回 ${r}`); }
  say(e.OPENAI_API_KEY, "OpenAI key（选填）", "没填就全部用 DeepSeek");
  if (e.OPENAI_API_KEY) { const r = await post(`${e.PA_OPENAI_BASE || "https://api.openai.com/v1"}/responses`, { model: "gpt-6.1-terra", input: "hi", max_output_tokens: 16 }, { authorization: `Bearer ${e.OPENAI_API_KEY}` }); say(r === 200, "OpenAI 能连上", `返回 ${r}`); }
  if (e.PA_EMBED_URL) { const r = await post(e.PA_EMBED_URL, { model: e.PA_EMBED_MODEL, input: ["hi"] }); say(r === 200, "向量模型", `返回 ${r}`); } else say(false, "向量模型（选填）", "没填就只做关键词检索");
  if (e.PA_RERANK_URL) { const r = await post(e.PA_RERANK_URL, { model: e.PA_RERANK_MODEL, query: "a", documents: ["b"] }); say(r === 200, "重排模型", `返回 ${r}`); }
  let chrome = false; try { const c = JSON.parse(readFileSync(join(data, "pa-browser/config.json"), "utf8")); chrome = (await fetch(`http://127.0.0.1:${c.cdpPort ?? 47831}/json/version`)).ok; } catch { try { chrome = (await fetch("http://127.0.0.1:47831/json/version")).ok; } catch {} }
  say(chrome, "浏览器", process.platform === "linux" ? "装好 Chrome、TigerVNC、noVNC 后运行 pa browser" : "仅支持 Linux");
  say(existsSync(join(data, "pa-imgateway/feishu/config.json")), "飞书（选填）", "见 README");
}
function requireLinux(command) {
  if (process.platform === "linux") return;
  console.error(`pa ${command} 依赖 systemd，仅支持 Linux。`);
  process.exit(1);
}
function systemctl(...args) {
  const result = spawnSync("systemctl", ["--user", ...args], { stdio: "inherit" });
  if (result.status === 0) return;
  console.error(`systemctl --user ${args.join(" ")} 失败：${result.error?.message ?? result.signal ?? `退出码 ${result.status}`}`);
  process.exit(result.status ?? 1);
}
function browser() {
  requireLinux("browser");
  const code = cli("pa-browser", ["install", "--data-dir", join(data, "pa-browser")], { env: env(), stdio: "inherit" });
  if (code) process.exit(code);
  systemctl("daemon-reload");
  systemctl("enable", "--now", "pa-browser-chrome.service", "pa-browser-view.service");
}
// 开机自启：开机时跑一次 pa start
function autostart() {
  requireLinux("autostart");
  const dir = process.env.PA_UNIT_DIR ?? join(homedir(), ".config/systemd/user"), me = join(root, "bin/pa");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pa.service"), `[Unit]\nDescription=Personal Agent\nAfter=network-online.target\n[Service]\nType=oneshot\nRemainAfterExit=yes\nEnvironment="PATH=${process.env.PATH}" "PA_RUN=${run}"${process.env.PA_ENV ? ` "PA_ENV=${process.env.PA_ENV}"` : ""}\nExecStart="${me}" start\nExecStop="${me}" stop\n[Install]\nWantedBy=default.target\n`);
  systemctl("daemon-reload");
  systemctl("enable", ...(process.env.PA_UNIT_DIR ? ["--runtime"] : []), "--now", "pa.service");
}
async function job(name) {
  try {
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
    const running = () => {
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    if (!running()) throw new Error("PA 没在运行。");
    const result = await requestJob(data, pid, name, running);
    console.log(JSON.stringify(result));
    if (!result.ok || result.status !== "done") process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
// 登录模型服务商：pa login 列出能登录的，pa login openai-codex 走 ChatGPT 订阅。
async function login(request) {
  const terminal = consoleTerminal();
  process.exitCode = await requestLogin(data, request, terminal);
  terminal.close();
}
const commands = {
  doctor, browser, autostart,
  setup: () => console.log("模块", setup().join(" ")), start, stop, restart: async () => { await stop(); await start(); },
  status: () => console.log(alive() ? `运行中 ${url() ?? ""}` : "没在运行"), url: () => console.log(url() ?? "没在运行"),
  logs: () => spawnSync("tail", ["-n", "100", "-f", log], { stdio: "inherit" }),
  dream: () => job("dream"), digest: () => job("digest"),
  login: () => login(rest[0] ? { op: "login", target: rest[0], ...(rest[1] ? { method: rest[1] } : {}) } : { op: "list" }),
  logout: () => rest[0] ? login({ op: "logout", target: rest[0] }) : (console.log("pa logout <服务商>"), process.exit(2)),
  pair: () => process.exit(cli("pa-imgateway", ["--data-dir", data, rest.length ? "pair" : "pairs", ...rest], { env: env(), stdio: "inherit" })),
  mail: () => process.exit(cli("pa-mail", rest, { env: env(), stdio: "inherit" })),
  sense: () => process.exit(cli("pa-sense", rest.length ? rest : ["status"],
    { env: { ...process.env, PA_DATA_DIR: data }, stdio: "inherit" })),
  dump: () => process.exit(spawnSync(bin("dsh"), ["--profile", "pa", "--dump-config"], { env: env(), stdio: "inherit" }).status ?? 1),
};
if (!commands[cmd]) { console.log("pa start | stop | restart | status | url | logs | doctor | browser | autostart | pair <码> | login [服务商] | logout <服务商> | mail … | sense status | dream | digest"); process.exit(2); }
await commands[cmd]();
