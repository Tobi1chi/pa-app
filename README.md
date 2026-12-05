<div align="center">

<img src="https://raw.githubusercontent.com/Tobi1chi/DSH-OpenPA/main/brand/A-%E9%9D%9B%E8%93%9D%E5%BA%95%E5%A5%B6%E7%99%BD%E7%8C%AB.png" width="56" alt="DSH-OpenPA" />

# pa-app

**将 DSH-OpenPA 各功能模块组装为可运行的 Linux 个人助理发行版，提供网页对话界面与可选 IM 通道。**

**简体中文** · [English](README.en.md)

[![Ecosystem](https://img.shields.io/badge/Ecosystem-DSH--OpenPA-4150D6?style=flat-square)](https://github.com/Tobi1chi/DSH-OpenPA)
![Node](https://img.shields.io/badge/Node-%3E%3D24.9-339933?style=flat-square)
![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5-5B6EE1?style=flat-square)
![Status](https://img.shields.io/badge/Status-Default_Assembly-4150D6?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

[文档总览](https://github.com/Tobi1chi/DSH-OpenPA) · [模块文档](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/modules/pa-app.md) · [界面设计](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/design/README.md)

</div>

---

## 环境与安装

需要 Linux 环境与 **Node.js >= 24.9**。先将各模块仓库克隆到本仓库同级目录，再用 [`scripts/sync.mjs`](scripts/sync.mjs) 同步至 `modules/`：

```sh
cd ..
for r in pa-agentmsg pa-mem pa-browser pa-mail pa-policy pa-agenda pa-sense pa-ui; do
  git clone https://github.com/Tobi1chi/$r
done
git clone https://github.com/Tobi1chi/pa-imgateway pa-imgateway/gateway
git clone https://github.com/Tobi1chi/pa-imgateway-feishu pa-imgateway/feishu
git clone https://github.com/Tobi1chi/pa-imgateway-telegram pa-imgateway/telegram
cd pa-app && node scripts/sync.mjs
```

安装依赖、构建并启动：

```sh
npm install --ignore-scripts
npm run build
cp env.example .env   # 填写 DEEPSEEK_API_KEY，其余选填
bin/pa start
```

`bin/pa start` 会输出一次性登录网址。PA 默认仅监听本机（`127.0.0.1`），从其他设备访问需先建立 SSH 隧道：

```sh
ssh -N -L 8765:127.0.0.1:8765 -L 6087:127.0.0.1:6087 <Linux 主机>
```

运行 `bin/pa doctor` 可逐项检查 API Key、模型连通性、浏览器与飞书配置。全部环境变量见 [`env.example`](env.example)，组装配置见 [`profile/cordis.patch.yml`](profile/cordis.patch.yml)。

## 模块接入

### 浏览器自动化

```sh
cd /tmp && wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install ./google-chrome-stable_current_amd64.deb tigervnc-standalone-server novnc websockify fonts-noto-cjk
bin/pa browser
```

首次使用请打开 [noVNC 查看窗口](http://127.0.0.1:6087/vnc.html?autoconnect=1&resize=scale) 登录常用网站。

DSH 网页中可从对话右侧栏打开浏览器预览并接管。同机运行默认使用 `pa-browser` 的 `viewUrl` origin，也可将 `pa-ui.browserProxyTarget` 配为 DSH 宿主可达的 noVNC origin（例如 `http://127.0.0.1:6087`）。

### 飞书通道

将应用凭证写入 `run/data/pa-imgateway/feishu/config.json`（格式见 `modules/pa-imgateway/feishu/README.md`），执行 `bin/pa restart`。向机器人发送消息后，按其返回的配对指令执行 `bin/pa pair <码>`。

### 邮箱接入

```sh
bin/pa mail add gmail
```

按提示输入授权码，完成后执行 `bin/pa restart`。其他邮箱服务商配置见 `modules/pa-mail/README.md`。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `bin/pa start` / `stop` / `restart` / `status` | 启停与运行状态查看 |
| `bin/pa url` | 输出当前网页访问地址 |
| `bin/pa logs` | 查看运行日志（`tail -n 100 -f`） |
| `bin/pa doctor` | 逐项检查 Key、模型、浏览器与飞书配置 |
| `bin/pa browser` | 生成并启动浏览器与 noVNC 用户级 systemd 服务 |
| `bin/pa autostart` | 配置 systemd 用户服务实现开机自启 |
| `bin/pa pair <码>` / `bin/pa mail …` | 通道配对与邮箱账号管理 |
| `bin/pa sense status` | 查看感知网关连接器与事件投递状态 |
| `bin/pa login [服务商]` / `logout <服务商>` | 登录或登出模型服务商（如 `openai-codex`）；不带参数列出可登录项 |
| `bin/pa dream` | 立即触发正在运行的 PA 执行今日夜间整理（平时每晚 `00:10` 自动执行，错过会补） |
| `bin/pa digest` | 立即触发正在运行的 PA 发布今日晨报任务 |

## 模型与运行数据

- **模型分工**：主 PA 与信息聚合默认使用 `deepseek-official/deepseek-flash`；填写 `OPENAI_API_KEY` 后，浏览器助理默认改用 `openai/gpt-6.1-terra`。可在 `.env` 中预设，也可在网页「模型分工」中实时调整主 PA、信息聚合、浏览器与夜间整理模型，并查看已登录服务商。
- **打扰与审批**：网页「打扰和审批」中的晨报时间和开关对应 `pa-shell.digestAt` 与 `pa-shell.digestEnabled`，其余偏好由消息总线与通道网关保存。
- **模型格式与路由**：写为 `服务商/模型`。除 DeepSeek 直连和配置了 API Key 的 `openai` 外，其余服务商均通过 DSH 的 `pi-ai` 通道使用目录默认接口与模型。例如使用 ChatGPT 订阅：先运行 `bin/pa login openai-codex`（服务器环境选择设备码登录并按提示在浏览器输入代码），再将模型设为 `openai-codex/gpt-6.1-terra` 并 `bin/pa restart`。该路线与 Codex 共用订阅额度，额度耗尽时请求会直接失败。
- **数据目录**：运行状态集中存放在 `run/`。`run/data` 保存记忆、日程与消息，`run/home` 保存 DSH 会话；迁移主机时拷贝整个 `run/` 目录即可。

## 更新模块

```sh
node scripts/sync.mjs
npm install --ignore-scripts && npm run build && bin/pa restart
```

## 许可

MIT，见 [LICENSE](LICENSE)。
