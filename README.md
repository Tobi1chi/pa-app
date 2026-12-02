# pa-app

把各模块装成一个能用的个人助理。跑在 Linux 上，用网页和它说话，飞书可选。

## 装

要 Node 24.9 以上。先把各模块的仓库克隆到本仓库旁边，再收进 `modules/`。

```sh
cd ..
for r in pa-agentmsg pa-mem pa-browser pa-mail pa-policy pa-agenda pa-ui; do git clone https://github.com/Tobi1chi/$r; done
git clone https://github.com/Tobi1chi/pa-imgateway pa-imgateway/gateway
git clone https://github.com/Tobi1chi/pa-imgateway-feishu pa-imgateway/feishu
git clone https://github.com/Tobi1chi/pa-imgateway-telegram pa-imgateway/telegram
cd pa-app && node scripts/sync.mjs
```

```sh
npm install --ignore-scripts
npm run build
cp env.example .env   # 填 DEEPSEEK_API_KEY，其余选填
bin/pa start
```

`bin/pa start` 会打印一个网址。PA 只监听本机，从别的电脑打开要先建隧道。

```sh
ssh -N -L 8765:127.0.0.1:8765 -L 6087:127.0.0.1:6087 <Linux 主机>
```

`bin/pa doctor` 逐项检查 key、模型、浏览器和飞书。

## 浏览器

```sh
cd /tmp && wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install ./google-chrome-stable_current_amd64.deb tigervnc-standalone-server novnc websockify fonts-noto-cjk
bin/pa browser
```

第一次在 [查看窗口](http://127.0.0.1:6087/vnc.html?autoconnect=1&resize=scale) 里登录常用网站。

DSH 网页里可从对话右栏打开浏览器预览并接管。同机运行会用 pa-browser 的 `viewUrl` origin，也可将 `pa-ui.browserProxyTarget` 配成 DSH 宿主能访问的 noVNC origin，例如 `http://127.0.0.1:6087`。

## 飞书

把应用信息写到 `run/data/pa-imgateway/feishu/config.json`（写法见 modules/pa-imgateway/feishu/README.md），`bin/pa restart`。给机器人发一句话，按它回的命令配对，形如 `bin/pa pair <码>`。

## 邮箱

```sh
bin/pa mail add gmail
```

其他邮箱见 modules/pa-mail/README.md。

授权码自己输入。加好后 `bin/pa restart`。

## 命令

| 命令 | 作用 |
| --- | --- |
| `pa start`、`stop`、`restart`、`status` | 开关和查看 |
| `pa url` | 打印当前网址 |
| `pa logs` | 看日志 |
| `pa doctor` | 检查配置 |
| `pa browser` | 装好浏览器后生成并启动用户服务 |
| `pa autostart` | 开机自启 |
| `pa pair <码>`、`pa mail …` | 通道配对、管理邮箱账号 |
| `pa login [服务商]`、`pa logout <服务商>` | 登录模型服务商（比如 `openai-codex` 用 ChatGPT 订阅）；不带参数列出能登录的 |
| `pa dream` | 让正在运行的 PA 立刻执行今天的夜间整理任务。平时每晚 00:10 自动跑，错过会补 |
| `pa digest` | 让正在运行的 PA 发布今天的晨报任务 |

数据都在 `run/`。`run/data` 是记忆、日程、消息，`run/home` 是 DSH 会话，搬家时整个目录拷走。

## 模型

主 PA 和信息聚合默认 DeepSeek flash，浏览器助理在填了 OpenAI key 时用 gpt-6.1-terra。在 `.env` 里改。

网页「模型分工」可实时编辑主 PA、信息聚合、浏览器和夜间整理的模型，并查看已登录的服务商。「打扰和审批」中的晨报时间和开关对应 `pa-shell.digestAt`、`pa-shell.digestEnabled`，其余偏好由消息总线和通道网关保存。

模型写成 `服务商/模型`。除了 DeepSeek 直连和填了 key 的 `openai`，其他服务商都走 DSH 的 pi-ai 通道，用目录里的默认接口和模型。比如用 ChatGPT 订阅：先 `pa login openai-codex`（服务器上选设备码登录，按提示在浏览器里输码），再把模型写成 `openai-codex/gpt-6.1-terra`，`pa restart`。订阅额度和 Codex 共用，用完时请求会直接失败。

## 更新模块

`node scripts/sync.mjs` 把旁边各仓库的源码收进 `modules/`，再 `npm install --ignore-scripts && npm run build && bin/pa restart`。

## 许可

MIT，见 [LICENSE](LICENSE)。
