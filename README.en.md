<div align="center">

<img src="https://raw.githubusercontent.com/Tobi1chi/DSH-OpenPA/main/brand/A-%E9%9D%9B%E8%93%9D%E5%BA%95%E5%A5%B6%E7%99%BD%E7%8C%AB.png" width="56" alt="DSH-OpenPA" />

# pa-app

**Central assembly repository that packages DSH-OpenPA modules into a runnable Personal Assistant on Linux with a web UI and optional IM channels.**

[简体中文](README.md) · **English**

[![Ecosystem](https://img.shields.io/badge/Ecosystem-DSH--OpenPA-4150D6?style=flat-square)](https://github.com/Tobi1chi/DSH-OpenPA)
![Node](https://img.shields.io/badge/Node-%3E%3D24.9-339933?style=flat-square)
![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5-5B6EE1?style=flat-square)
![Status](https://img.shields.io/badge/Status-Default_Assembly-4150D6?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

[Overview](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/README.en.md) · [Module Docs](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/modules/pa-app.md) · [UI Design](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/design/README.md)

</div>

---

## Setup & Installation

Requires Linux and **Node.js >= 24.9**. Clone sibling module repositories alongside `pa-app`, then sync them into `modules/` with [`scripts/sync.mjs`](scripts/sync.mjs):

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

Install dependencies, build, and start:

```sh
npm install --ignore-scripts
npm run build
cp env.example .env   # Fill DEEPSEEK_API_KEY; other fields are optional
bin/pa start
```

`bin/pa start` prints a web URL with a one-time token. The PA listens on `127.0.0.1` only; forward ports over SSH when accessing from another machine:

```sh
ssh -N -L 8765:127.0.0.1:8765 -L 6087:127.0.0.1:6087 <linux-host>
```

Run `bin/pa doctor` to verify API keys, model connectivity, browser services, and Feishu configuration. See [`env.example`](env.example) for environment variables and [`profile/cordis.patch.yml`](profile/cordis.patch.yml) for the assembly profile patch.

## Integrations

### Browser Automation

```sh
cd /tmp && wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install ./google-chrome-stable_current_amd64.deb tigervnc-standalone-server novnc websockify fonts-noto-cjk
bin/pa browser
```

For initial setup, open the [noVNC viewer](http://127.0.0.1:6087/vnc.html?autoconnect=1&resize=scale) to sign into frequently used websites.

Inside the DSH web UI, open browser preview and takeover from the right conversation sidebar. Same-host deployments reuse `pa-browser`'s `viewUrl` origin; otherwise set `pa-ui.browserProxyTarget` to a noVNC origin reachable by the DSH host (e.g., `http://127.0.0.1:6087`).

### Feishu

Write app credentials to `run/data/pa-imgateway/feishu/config.json` (see `modules/pa-imgateway/feishu/README.md` for schema) and run `bin/pa restart`. Message the bot and run the returned pairing command (e.g., `bin/pa pair <code>`).

### Mail

```sh
bin/pa mail add gmail
```

Enter your app password/authorization code when prompted, then run `bin/pa restart`. See `modules/pa-mail/README.md` for other mail providers.

## CLI Reference

| Command | Description |
| --- | --- |
| `bin/pa start` / `stop` / `restart` / `status` | Start, stop, restart, or inspect daemon status |
| `bin/pa url` | Print the active web UI URL |
| `bin/pa logs` | Tail runtime logs (`tail -n 100 -f`) |
| `bin/pa doctor` | Check API keys, models, browser, and Feishu setup |
| `bin/pa browser` | Generate and start systemd user services for Chrome and noVNC |
| `bin/pa autostart` | Enable systemd user service (`pa.service`) at boot |
| `bin/pa pair <code>` / `bin/pa mail …` | Channel pairing and mail account management |
| `bin/pa sense status` | Inspect `pa-sense` connectors and event delivery state |
| `bin/pa login [provider]` / `logout <provider>` | Authenticate model providers (e.g., `openai-codex`); omit argument to list providers |
| `bin/pa dream` | Trigger today's night consolidation job on the running PA (scheduled at `00:10` with missed-run catch-up) |
| `bin/pa digest` | Trigger today's morning digest job on the running PA |

## Models & Runtime Data

- **Model Assignment**: Main PA and info aggregation default to `deepseek-official/deepseek-flash`; when `OPENAI_API_KEY` is set, the browser assistant defaults to `openai/gpt-6.1-terra`. Defaults can be set in `.env` and edited live in the web UI under **Model Assignment** (main PA, info aggregation, browser, and night consolidation), which also lists authenticated providers.
- **Notifications & Approvals**: Digest schedule and toggle map to `pa-shell.digestAt` and `pa-shell.digestEnabled`; remaining notification preferences are persisted by the message bus and IM gateway.
- **Provider Routing**: Format models as `provider/model`. Except direct DeepSeek and key-configured `openai`, providers route through DSH's `pi-ai` catalog defaults. For a ChatGPT subscription: run `bin/pa login openai-codex` (choose device-code flow on headless servers and enter the code in a browser), set the model to `openai-codex/gpt-6.1-terra`, and run `bin/pa restart`. Quota is shared with Codex; requests fail directly when exhausted.
- **Data Layout**: All runtime state resides under `run/` (`run/data` for memory, agenda, and messages; `run/home` for DSH sessions). Copy the entire `run/` directory when migrating hosts.

## Updating Modules

```sh
node scripts/sync.mjs
npm install --ignore-scripts && npm run build && bin/pa restart
```

## License

MIT, see [LICENSE](LICENSE).
