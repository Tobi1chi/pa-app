import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { findFlow, loginSocket, requestLogin, serveLogins, type LoginHost, type LoginPrompt, type LoginTerminal } from "../src/login.ts";

class Declined extends Error {}
const flows = [{ key: "llm-pi-ai/openai-codex", label: "OpenAI Codex", methods: [{ id: "oauth", label: "ChatGPT" }], inFlight: false }];

function setup(t: TestContext, begin: LoginHost["begin"]) {
  const dir = mkdtempSync("/tmp/pal-"); // Unix 套接字路径有长度上限，放短目录
  const signed = new Set<string>(["llm-pi-ai/openai-codex"]);
  const host: LoginHost = {
    flows: () => flows, signedIn: async key => signed.has(key), begin,
    logout: async key => { signed.delete(key); }, declined: () => new Declined(),
  };
  const stop = serveLogins(dir, () => host);
  t.after(() => { stop(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, signed };
}
function terminal(answers: (prompt: LoginPrompt, signal: AbortSignal) => Promise<string | null>) {
  const out: string[] = [];
  const term: LoginTerminal = { print: text => out.push(text), ask: answers };
  return { out, term };
}
const ready = () => new Promise(r => setTimeout(r, 30));

test("登录时把网址和验证码转给终端，选择题和密钥都能答，成功后报已登录", async t => {
  const seen: unknown[] = [];
  const { dir } = setup(t, async ({ key, interaction }) => {
    assert.equal(key, "llm-pi-ai/openai-codex");
    const method = await interaction.prompt({ kind: "select", message: "方式", options: [{ id: "browser", label: "浏览器" }, { id: "device_code", label: "设备码" }] });
    interaction.notify({ message: "去这里输码", url: "https://auth.example/device", code: "ABCD-1234" });
    const secret = await interaction.prompt({ kind: "secret", message: "粘贴密钥" });
    seen.push(method, secret);
    return { status: "authorized" };
  });
  await ready();
  assert.equal(statSync(loginSocket(dir)).mode & 0o777, 0o600);
  const { out, term } = terminal(async prompt => prompt.kind === "select" ? "device_code" : "s3cret");
  assert.equal(await requestLogin(dir, { op: "login", target: "openai-codex" }, term), 0);
  assert.deepEqual(seen, ["device_code", "s3cret"]);
  assert.match(out.join("\n"), /https:\/\/auth\.example\/device[\s\S]*ABCD-1234[\s\S]*OpenAI Codex 已登录/);
});

test("用户不答算取消，终端断开会撤销正在跑的登录", async t => {
  let aborted: Promise<void> | undefined;
  const { dir } = setup(t, async ({ interaction, signal }) => {
    aborted = new Promise(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    try { await interaction.prompt({ kind: "text", message: "验证码" }); }
    catch (error) { if (error instanceof Declined) return { status: "cancelled" }; throw error; }
    return { status: "authorized" };
  });
  await ready();
  const { out, term } = terminal(async () => null);
  assert.equal(await requestLogin(dir, { op: "login", target: "llm-pi-ai/openai-codex" }, term), 1);
  assert.match(out.join("\n"), /登录已取消/);
  await aborted;
});

test("流程撤下的问题终端不再等，列表和退出登录可用，找不到的服务商报错", async t => {
  const { dir, signed } = setup(t, async ({ interaction }) => {
    const withdraw = new AbortController();
    const pasted = interaction.prompt({ kind: "text", message: "粘贴跳转网址", signal: withdraw.signal }).catch(() => "callback");
    setTimeout(() => withdraw.abort(), 20); // 浏览器回调先到
    assert.equal(await pasted, "callback");
    return { status: "authorized" };
  });
  await ready();
  let gaveUp = false;
  const { term } = terminal((_prompt, signal) => new Promise(resolve => signal.addEventListener("abort", () => { gaveUp = true; resolve(null); })));
  assert.equal(await requestLogin(dir, { op: "login", target: "openai-codex" }, term), 0);
  assert.ok(gaveUp);

  const list = terminal(async () => null);
  assert.equal(await requestLogin(dir, { op: "list" }, list.term), 0);
  assert.deepEqual(list.out, ["已登录  openai-codex  OpenAI Codex"]);
  assert.equal(await requestLogin(dir, { op: "logout", target: "openai-codex" }, terminal(async () => null).term), 0);
  assert.equal(signed.size, 0);
  const missing = terminal(async () => null);
  assert.equal(await requestLogin(dir, { op: "login", target: "nope" }, missing.term), 1);
  assert.match(missing.out[0], /没有叫 nope 的登录项/);
});

test("PA 没在运行时提示先启动", async () => {
  const { out, term } = terminal(async () => null);
  assert.equal(await requestLogin("/tmp/pal-none-" + process.pid, { op: "list" }, term), 1);
  assert.deepEqual(out, ["PA 没在运行，先 pa start。"]);
  assert.equal(findFlow(flows, "openai-codex")?.label, "OpenAI Codex");
});
