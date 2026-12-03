// pa login：在终端里登录 DSH 的模型服务商（pi-ai 的 OAuth 或交互式密钥）。
// 登录流程跑在 PA 进程里，凭据由 DSH 自己存；终端只负责显示网址、验证码和回答提问。
// 两边经运行目录下一个只有本人能访问的 Unix 套接字逐行交换 JSON。
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

export interface LoginNotice { message: string; url?: string; code?: string }
export type LoginPrompt = { message: string; signal?: AbortSignal } & (
  | { kind: "text" | "secret"; placeholder?: string }
  | { kind: "select"; options: readonly { id: string; label: string }[] });
export interface LoginFlow { key: string; label: string; methods: readonly { id: string; label: string }[]; inFlight: boolean }

/** 登录服务端需要的 DSH 能力，插件里用 ctx.authorization 和 ctx.credentials 接上。 */
export interface LoginHost {
  flows(): readonly LoginFlow[];
  signedIn(key: string): Promise<boolean>;
  begin(request: { key: string; method?: string; signal: AbortSignal;
    interaction: { notify(notice: LoginNotice): void; prompt(prompt: LoginPrompt): Promise<string> } }): Promise<{ status: string }>;
  logout(key: string): Promise<void>;
  /** 用户拒绝回答时抛的错误，DSH 据此把这次登录记为取消而不是故障。 */
  declined(): Error;
}

export const loginSocket = (data: string) => join(data, "login.sock");

const send = (socket: Socket, value: object) => { if (!socket.destroyed) socket.write(JSON.stringify(value) + "\n"); };
const lines = (socket: Socket, on: (value: any) => void) =>
  createInterface({ input: socket }).on("error", () => {}).on("line", line => { try { on(JSON.parse(line)); } catch { /* 坏行直接丢 */ } });

/** 用户可以只写服务商名（openai-codex），也可以写完整的凭据键（llm-pi-ai/openai-codex）。 */
export function findFlow(flows: readonly LoginFlow[], target: string) {
  return flows.find(f => f.key === target) ?? flows.find(f => f.key === `llm-pi-ai/${target}`);
}

export function serveLogins(data: string, host: () => LoginHost | undefined) {
  const path = loginSocket(data);
  const report = (error: NodeJS.ErrnoException) => {
    const tooLong = error.code === "ENAMETOOLONG" || (error.code === "EINVAL" && Buffer.byteLength(path) > 100);
    const hint = tooLong ? "，请把 PA_RUN 设为更短的路径后重启" : "";
    console.error(`[pa-shell] 无法启用终端登录（${path}）：${error.message}${hint}`);
  };
  try {
    if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
  } catch (error) {
    report(error as NodeJS.ErrnoException);
    return () => {};
  }
  const server = createServer(socket => {
    const abort = new AbortController();
    const answers = new Map<number, { resolve(v: string): void; reject(e: Error): void }>();
    let next = 0, started = false;
    socket.on("close", () => {
      abort.abort();
      for (const a of answers.values()) a.reject(new Error("终端已断开"));
    });
    socket.on("error", () => {});
    lines(socket, async msg => {
      const answer = answers.get(msg.id);
      if (answer && (msg.type === "answer" || msg.type === "decline")) {
        answers.delete(msg.id);
        return msg.type === "answer" ? answer.resolve(String(msg.value ?? "")) : answer.reject(host()!.declined());
      }
      if (started) return;
      started = true;
      const h = host();
      try {
        if (!h) throw new Error("这个 PA 没装登录服务（DSH 的 authorization 或 credentials 没加载）。");
        if (msg.op === "list") {
          const flows = await Promise.all(h.flows().map(async f => ({ ...f, signedIn: await h.signedIn(f.key) })));
          return send(socket, { type: "list", flows });
        }
        const flow = findFlow(h.flows(), String(msg.target ?? ""));
        if (!flow) throw new Error(`没有叫 ${msg.target} 的登录项。运行 pa login 看能登录哪些。`);
        if (msg.op === "logout") {
          await h.logout(flow.key);
          return send(socket, { type: "done", status: "signed-out", label: flow.label });
        }
        if (msg.op !== "login") throw new Error(`不认识的操作 ${msg.op}`);
        const outcome = await h.begin({
          key: flow.key, signal: abort.signal, ...(msg.method ? { method: String(msg.method) } : {}),
          interaction: {
            notify: notice => send(socket, { type: "notice", ...notice }),
            prompt: ({ signal, ...prompt }) => new Promise<string>((resolve, reject) => {
              const id = ++next;
              answers.set(id, { resolve, reject });
              send(socket, { type: "prompt", id, ...prompt });
              // 浏览器回调先到时，流程会撤下手输验证码的那个问题。
              signal?.addEventListener("abort", () => {
                if (!answers.delete(id)) return;
                send(socket, { type: "withdraw", id });
                reject(new Error("问题已撤下"));
              }, { once: true });
            }),
          },
        });
        send(socket, { type: "done", status: outcome.status, label: flow.label });
      } catch (error) {
        send(socket, { type: "error", message: error instanceof Error ? error.message : String(error) });
      } finally {
        socket.end();
      }
    });
  });
  server.on("error", report);
  server.listen(path, () => { try { chmodSync(path, 0o600); } catch { /* 已被关掉 */ } });
  return () => {
    server.close();
    try { if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path); } catch {}
  };
}

/** 终端一侧：显示通知，回答提问。ask 在问题被撤下时会收到 abort。返回 null 表示用户不想答。 */
export interface LoginTerminal {
  print(text: string): void;
  ask(prompt: LoginPrompt, signal: AbortSignal): Promise<string | null>;
}

export type LoginRequest = { op: "list" } | { op: "login"; target: string; method?: string } | { op: "logout"; target: string };

export function requestLogin(data: string, request: LoginRequest, terminal: LoginTerminal): Promise<number> {
  return new Promise(resolve => {
    const socket = connect(loginSocket(data));
    const pending = new Map<number, AbortController>();
    let code = 1;
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const tooLong = error.code === "ENAMETOOLONG" || (error.code === "EINVAL" && Buffer.byteLength(loginSocket(data)) > 100);
      const msg = error.code === "ENOENT" || error.code === "ECONNREFUSED"
        ? "连不上终端登录服务（PA 没在运行请先 pa start，或用 pa logs 查看原因）。"
        : tooLong
          ? `终端登录套接字路径过长，请把 PA_RUN 设为更短的路径：${error.message}`
          : `连不上 PA：${error.message}`;
      terminal.print(msg);
      resolve(1);
    });
    socket.on("close", () => { for (const c of pending.values()) c.abort(); resolve(code); });
    socket.on("connect", () => send(socket, request));
    lines(socket, async msg => {
      switch (msg.type) {
        case "list":
          if (!msg.flows.length) terminal.print("没有可以登录的服务商。");
          for (const f of msg.flows) terminal.print(`${f.signedIn ? "已登录" : "未登录"}  ${f.key.replace(/^llm-pi-ai\//, "")}  ${f.label}`);
          code = 0;
          return;
        case "notice":
          terminal.print([msg.message, msg.url && `  打开：${msg.url}`, msg.code && `  输入：${msg.code}`].filter(Boolean).join("\n"));
          return;
        case "prompt": {
          const controller = new AbortController();
          pending.set(msg.id, controller);
          const value = await terminal.ask(msg, controller.signal).catch(() => null);
          if (!pending.delete(msg.id)) return;
          send(socket, value === null ? { type: "decline", id: msg.id } : { type: "answer", id: msg.id, value });
          return;
        }
        case "withdraw":
          pending.get(msg.id)?.abort();
          pending.delete(msg.id);
          return;
        case "done":
          terminal.print(msg.status === "authorized" ? `${msg.label} 已登录。` : msg.status === "signed-out" ? `${msg.label} 已退出登录。` : "登录已取消。");
          code = msg.status === "authorized" || msg.status === "signed-out" ? 0 : 1;
          return;
        case "error":
          terminal.print(`失败：${msg.message}`);
          code = 1;
      }
    });
  });
}

/** 真终端：选择题列编号，密钥输入不回显。 */
export function consoleTerminal(): LoginTerminal & { close(): void } {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  let mute = false;
  const write = (rl as any)._writeToOutput?.bind(rl);
  if (write) (rl as any)._writeToOutput = (s: string) => { if (!mute || /\n/.test(s)) write(mute ? "\n" : s); };
  return {
    print: text => console.log(text),
    async ask(prompt, signal) {
      let question = prompt.message;
      if (prompt.kind === "select") question += "\n" + prompt.options.map((o, i) => `  ${i + 1}. ${o.label}`).join("\n") + "\n选几：";
      else question += prompt.placeholder ? `（${prompt.placeholder}）：` : "：";
      try {
        const answer = await new Promise<string>((resolve, reject) => {
          rl.question(question + " ", { signal }, resolve);
          signal.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
          mute = prompt.kind === "secret";
        });
        mute = false;
        if (prompt.kind !== "select") return answer.trim();
        const n = Number(answer.trim());
        return prompt.options[n - 1]?.id ?? prompt.options.find(o => o.id === answer.trim())?.id ?? null;
      } catch {
        mute = false;
        if (signal.aborted) console.log("（不用输入了）");
        return null;
      }
    },
    close: () => rl.close(),
  };
}
