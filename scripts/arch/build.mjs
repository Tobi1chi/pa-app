// Builds the architecture graph (.arch/graph.json) from the code facts and arch/manifest.yml.
// Stages are the goals of the loop; each plugin is a subsystem whose children are its packages; agents are nodes of their own.
// node scripts/arch/build.mjs [--arch <.arch dir>]...   writes arch/graph.json, then the graph and dashboard of each
// .arch. Default: the sibling PersonalAgentTry/.arch and DSH-OpenPA/.arch, whichever exist. Facts and open items stay
// with the arch CLI.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { extract, readYaml, root } from "./extract.mjs";

export const defaultArchDirs = ["../PersonalAgentTry/.arch", "../DSH-OpenPA/.arch"].map((d) => resolve(root, d));
/** The graph the code describes, kept in this repo so `npm test` can tell when code and graph part ways. */
export const snapshotFile = join(root, "arch/graph.json");
/** Which events exist, who publishes them and which agents they wake. */
export const eventsFile = join(root, "arch/events.md");

const ROLE = {
  core: "核心逻辑，不依赖 DSH",
  dsh: "DSH 适配层：注册工具、挂钩子、提供服务",
  providers: "可替换的外部实现（模型、厂商接口）",
  conformance: "契约测试和测试替身",
  connectors: "来源连接器",
  cli: "命令行",
  shell: "组装层",
};
const list = (items) => items.join("、");

/** The graph as the code and manifest describe it. Pure: same inputs, same graph. */
export function generate(facts = extract(), manifest = readYaml(join(root, "arch/manifest.yml"))) {
  const problems = [];
  const stageIndex = new Map(manifest.stages.map((s, i) => [s.label, i]));
  const stageOf = (what, stage) => {
    if (!stageIndex.has(stage)) problems.push(`${what} 的阶段「${stage}」不在 stages 里。`);
    return stage;
  };

  const nodes = [];
  const user = manifest.user;
  nodes.push({ id: "user", label: user.label, status: "solid", type: "port", stage: "", spec: user.spec, role: "entry", impl: "built", file_path: "", last_tag: "" });

  // Plugins: one subsystem each, children are its packages.
  const moduleNode = new Map();
  for (const mod of facts.modules) {
    const m = manifest.plugins[mod.id];
    if (!m) { problems.push(`插件 ${mod.id} 没写进 arch/manifest.yml 的 plugins。`); continue; }
    moduleNode.set(mod.id, m.id);
    const stage = stageOf(mod.id, m.stage);
    const children = mod.packages.map((p) => {
      const short = p.name.split("/")[1];
      return {
        id: `${m.id}__${short.replace(/[^a-z0-9]/g, "_")}`, label: p.name, status: "solid", type: "port", stage,
        spec: `${p.description || ROLE[short] || ROLE[short.split("-")[0]] || "插件包"}。代码：${p.dir}`,
        file_path: p.dir, last_tag: "", impl: "built", verify: { level: p.tests ? "unit" : "none", date: "" }, refs: [],
      };
    });
    const idOf = new Map(mod.packages.map((p, i) => [p.name, children[i].id]));
    const inner = mod.packages.flatMap((p) => p.internal.map((d) => ({ from: idOf.get(p.name), to: idOf.get(d), contract: "调用" })));
    const depended = new Set(inner.map((e) => e.to)), depending = new Set(inner.map((e) => e.from));
    const lines = [m.purpose];
    for (const s of m.alsoStages ?? []) lines.push(`也属于：${stageOf(mod.id, s)}`);
    if (mod.provides.length) lines.push(`提供服务：${list(mod.provides)}`);
    if (mod.uses.length) lines.push(`使用服务：${list(mod.uses)}`);
    if (mod.tools.length) lines.push(`注册工具：${list(mod.tools)}`);
    if (mod.publishes.length) lines.push(`发布事件：${list(mod.publishes)}`);
    lines.push(`代码：${mod.dir}`);
    if (children.length === 1) {
      // A one-package plugin has nothing to open up; it stays a plain node that carries its package's state.
      const [only] = children;
      nodes.push({ ...only, id: m.id, label: `${mod.id} · ${m.label}`, type: "plugin", spec: lines.join("\n"), refs: [mod.dir] });
      continue;
    }
    nodes.push({
      id: m.id, label: `${mod.id} · ${m.label}`, status: "super_node", type: "super_node", stage, spec: lines.join("\n"),
      file_path: "", last_tag: "", topology: "pipeline", promoted: true, children, inner_edges: inner,
      entry_children: children.filter((c) => !depended.has(c.id)).map((c) => c.id),
      exit_children: children.filter((c) => !depending.has(c.id)).map((c) => c.id),
      refs: [mod.dir],
    });
  }
  for (const id of Object.keys(manifest.plugins)) if (!facts.modules.some((m) => m.id === id)) problems.push(`manifest 里的插件 ${id} 没有被 bin/pa 加载。`);

  // Who owns each tool.
  const owner = new Map();
  // The shell re-registers some tools for the nightly session; the plugin that owns the data owns the tool.
  const shellLast = [...facts.modules].sort((a, b) => (a.id === "pa-shell") - (b.id === "pa-shell"));
  for (const mod of shellLast) for (const t of mod.tools) if (moduleNode.has(mod.id) && !owner.has(t)) owner.set(t, moduleNode.get(mod.id));
  for (const t of manifest.dsh.tools) owner.set(t, manifest.dsh.id);
  for (const [t, node] of Object.entries(manifest.toolOwners ?? {})) owner.set(t, node);

  // Agents.
  const agentSpecs = [];
  for (const [key, a] of Object.entries(manifest.agents)) {
    const resident = facts.agents.find((x) => x.key === key);
    let tools, subscribes = [], where;
    if (resident) {
      tools = resident.tools; subscribes = resident.subscribes; where = `常驻会话 ${resident.session}`;
    } else if (a.toolFiles) {
      tools = [...new Set(Object.entries(a.toolFiles).flatMap(([mod, files]) => facts.toolsInFiles(mod, files))
        .concat(key === "dream" ? facts.dream.extraTools : []))].sort();
      where = key === "dream" ? (facts.dream.preset ? "DSH 预设 dream，每晚一个新会话" : "缺少 preset-dream") : "DSH 预设，按次开的子助理";
      if (key === "dream" && !facts.dream.preset) problems.push("profile 里没有 preset-dream。");
    } else { problems.push(`助理 ${key} 既不在 profile 的 agents 里，也没写 toolFiles。`); continue; }
    const lines = [a.purpose, where];
    if (subscribes.length) lines.push(`订阅：${list(subscribes)}`);
    lines.push(`工具：${list(tools)}`);
    nodes.push({
      id: a.id, label: a.label, status: "solid", type: "agent", stage: stageOf(key, a.stage), spec: lines.join("\n"),
      impl: "built", file_path: "", last_tag: "", refs: ["profile/cordis.patch.yml"],
    });
    agentSpecs.push({ key, id: a.id, tools, subscribes, main: resident?.main });
  }
  for (const a of facts.agents) if (!manifest.agents[a.key]) problems.push(`profile 里的助理 ${a.key} 没写进 manifest 的 agents。`);

  const dsh = manifest.dsh;
  nodes.push({ id: dsh.id, label: dsh.label, status: "solid", type: "runtime", stage: stageOf("dsh", dsh.stage), spec: `${dsh.spec}\n内置工具：${list(dsh.tools)}`, impl: "built", file_path: "", last_tag: "", refs: ["node_modules/@deepseek-ai/dsh"] });
  for (const r of manifest.reserve ?? []) nodes.push({ id: r.id, label: r.label, status: "fog", type: "port", stage: stageOf(r.id, r.stage), spec: r.spec, impl: "planned", file_path: "", last_tag: "" });

  // Links: every reason one node talks to another, before they are merged into edges.
  // `via` says what the link is: call (service call), flow (a service call that carries messages, from flowCalls),
  // publish (events onto the bus), inbox (bus wakes an agent), tool (an agent uses a tool), stated (manifest edge).
  const ids = new Set(nodes.map((n) => n.id));
  const links = [];
  const add = (from, to, contract, via, kind = "primary") => {
    if (!ids.has(from) || !ids.has(to)) { problems.push(`连线 ${from} → ${to} 指向不存在的节点。`); return; }
    links.push({ from, to, contract, via, kind });
  };
  const flows = new Map((manifest.flowCalls ?? []).map((f) => [`${f.from}\u0000${f.to}`, f]));
  const busId = moduleNode.get("pa-agentmsg");
  const provider = new Map(facts.modules.flatMap((m) => m.provides.map((s) => [s, moduleNode.get(m.id)])));
  for (const mod of facts.modules) {
    const from = moduleNode.get(mod.id);
    if (!from) continue;
    for (const s of mod.uses) {
      const to = provider.get(s), flow = flows.get(`${from}\u0000${to}`);
      if (flow) { flow.seen = true; add(from, to, `${flow.contract}（调用 ${s}）`, "flow"); }
      else add(from, to, `调用 ${s}`, "call");
    }
    if (mod.publishes.length && from !== busId) add(from, busId, `发布事件 ${list(mod.publishes)}`, "publish");
  }
  for (const a of agentSpecs) {
    const inbox = [...(a.main ? ["用户的话"] : []), ...a.subscribes, "其他助理的消息"];
    if (facts.agents.some((x) => x.key === a.key)) add(busId, a.id, `收件箱：${list(inbox)}`, "inbox");
    const byOwner = new Map();
    for (const t of a.tools) {
      const o = owner.get(t);
      if (!o) { problems.push(`${a.key} 用的工具 ${t} 找不到是谁注册的。`); continue; }
      if (!byOwner.has(o)) byOwner.set(o, []);
      byOwner.get(o).push(t);
    }
    for (const [o, tools] of byOwner) {
      // Handing a task to a subagent is part of the flow, not just a capability.
      const handoff = tools.some((t) => facts.delegateTools.includes(t)) && o !== busId;
      add(a.id, o, `工具 ${list(tools)}`, handoff ? "stated" : "tool");
    }
  }
  for (const e of manifest.edges ?? []) add(e.from, e.to, e.contract, "stated", e.kind ?? "primary");
  for (const f of flows.values()) if (!f.seen) problems.push(`manifest 的 flowCalls 里 ${f.from} → ${f.to} 在代码里没有对应的服务调用。`);

  // Plugin level: service calls are dependencies (`dep`); everything else is a path messages and events travel.
  const moduleEdges = merge(links.map((l) => ({ ...l, dep: l.via === "call" })));

  // Stage level: the bus is transport. An event goes from what produced it to the agents subscribed to it,
  // and the user's words from the gateway to the main agent. Service calls and tool use are dependencies,
  // except handing work to a subagent.
  const mainId = agentSpecs.find((a) => a.main)?.id;
  const published = new Map();
  for (const mod of facts.modules) for (const k of mod.publishes) published.set(k, moduleNode.get(mod.id));
  for (const [k, origin] of Object.entries(manifest.eventOrigin ?? {})) {
    if (!published.has(k)) problems.push(`manifest 的 eventOrigin 里 ${k} 没有插件发布。`);
    else if (!ids.has(origin)) problems.push(`manifest 的 eventOrigin 里 ${k} 指向不存在的节点 ${origin}。`);
    else published.set(k, origin);
  }
  const matches = (sub, kind) => sub === kind || (sub.endsWith(".*") && kind.startsWith(sub.slice(0, -1)));
  const routes = [];
  for (const a of agentSpecs) for (const sub of a.subscribes) {
    const kinds = [...published.keys()].filter((k) => matches(sub, k));
    if (!kinds.length) problems.push(`助理 ${a.key} 订阅的 ${sub} 没有插件发布。`);
    for (const k of kinds) routes.push({ kind: k, from: published.get(k), to: a.id, sub });
  }
  const stageLinks = [];
  for (const l of links) {
    if (l.via === "publish" || l.via === "inbox") continue;
    if (l.via === "flow" && l.to === busId && mainId) { stageLinks.push({ ...l, to: mainId, contract: manifest.flowCalls.find((f) => f.from === l.from && f.to === busId).contract, dep: false }); continue; }
    if (l.via === "flow" && l.from === busId) continue;
    stageLinks.push({ ...l, dep: l.via === "call" || l.via === "tool" });
  }
  const routed = new Map();
  for (const r of routes) {
    const key = `${r.from}\u0000${r.to}`;
    if (!routed.has(key)) routed.set(key, { from: r.from, to: r.to, kinds: [] });
    routed.get(key).kinds.push(r.kind);
  }
  for (const r of routed.values()) stageLinks.push({ from: r.from, to: r.to, contract: `事件 ${list(r.kinds)}`, via: "event", kind: "primary", dep: false });

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const stageId = new Map(manifest.stages.map((s) => [s.label, s.id]));
  const place = (id) => (byId.get(id)?.stage ? stageId.get(byId.get(id).stage) : id);
  const label = (id) => byId.get(id)?.label ?? id;
  const inner = new Map(manifest.stages.map((s) => [s.id, []]));
  const across = [];
  for (const l of stageLinks) {
    const a = place(l.from), b = place(l.to);
    if (a === b) continue;
    across.push({ ...l, from: a, to: b, contract: `${label(l.from)} → ${label(l.to)}：${l.contract}`, ends: [l.from, l.to] });
  }
  for (const e of moduleEdges) {
    const a = place(e.from), b = place(e.to);
    if (a === b && inner.has(a)) inner.get(a).push(e);
  }

  const order = (n) => (n.stage ? stageIndex.get(n.stage) + 1 : 0);
  nodes.sort((a, b) => order(a) - order(b) || (a.status === "fog") - (b.status === "fog"));
  const top = nodes.filter((n) => !n.stage);
  for (const s of manifest.stages) {
    const children = nodes.filter((n) => n.stage === s.label);
    const edgesIn = inner.get(s.id);
    const outside = across.filter((l) => l.from === s.id).map((l) => l.ends[0]);
    const inside = across.filter((l) => l.to === s.id).map((l) => l.ends[1]);
    const uniq = (xs) => [...new Set(xs)].filter((x) => children.some((c) => c.id === x));
    const built = children.filter((c) => c.status !== "fog");
    top.push({
      id: s.id, label: s.label, status: "super_node", type: "stage", stage: "", spec: [s.purpose, `包含：${list(built.map((c) => c.label))}`].join("\n"),
      impl: built.length ? "built" : "planned", file_path: "", last_tag: "", topology: "pipeline", promoted: true,
      children, inner_edges: edgesIn, entry_children: uniq(inside), exit_children: uniq(outside), refs: [],
    });
  }
  return { nodes: top, edges: merge(across), problems, routes };
}

/** One edge per ordered pair; a pair used both ways becomes one bidirectional edge. A pair is a dependency only if all its links are. */
function merge(links) {
  const pairs = new Map();
  for (const l of links) {
    const key = `${l.from}\u0000${l.to}`;
    if (!pairs.has(key)) pairs.set(key, { from: l.from, to: l.to, kind: l.kind, dep: true, contracts: [] });
    const p = pairs.get(key);
    if (!p.contracts.includes(l.contract)) p.contracts.push(l.contract);
    p.dep &&= l.dep;
  }
  const edges = [];
  for (const e of pairs.values()) {
    const back = pairs.get(`${e.to}\u0000${e.from}`);
    if (e.done) continue;
    const dep = e.dep ? { dep: true } : {};
    if (back && e.kind === "primary" && back.kind === "primary" && e.dep === back.dep) {
      back.done = true;
      edges.push({ from: e.from, to: e.to, kind: "bidirectional", ...dep, contract: `${e.contracts.join("；")} ⇄ ${back.contracts.join("；")}` });
    } else edges.push({ from: e.from, to: e.to, ...(e.kind !== "primary" ? { kind: e.kind } : {}), ...dep, contract: e.contracts.join("；") });
  }
  return edges;
}

/** The event catalog: who publishes each event kind, who is woken by it, and which stages it connects. */
export function eventCatalog(built, facts = extract(), manifest = readYaml(join(root, "arch/manifest.yml"))) {
  const nodes = built.nodes.flatMap((s) => [s, ...(s.children ?? [])]);
  const node = (id) => nodes.find((n) => n.id === id);
  const stageOf = (id) => node(id)?.stage || "—";
  const rows = [];
  for (const mod of facts.modules) for (const k of mod.publishes) {
    const publisher = manifest.plugins[mod.id];
    const origin = manifest.eventOrigin?.[k];
    const to = built.routes.filter((r) => r.kind === k);
    rows.push([
      `\`${k}\``,
      `${mod.id}${origin ? `，代${node(origin)?.label ?? origin}发布` : ""}`,
      to.length ? to.map((r) => `${node(r.to)?.label}（订阅 \`${r.sub}\`）`).join("、") : "没有助理订阅",
      to.length ? [...new Set(to.map((r) => `${stageOf(origin ?? publisher.id)} → ${stageOf(r.to)}`))].join("、") : stageOf(origin ?? publisher.id),
    ]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const userWords = (manifest.flowCalls ?? []).filter((f) => f.to === "pa_agentmsg");
  return [
    "# 事件目录",
    "",
    "<!-- 由 pa-app 的 node scripts/arch/build.mjs 从代码生成，请勿手改。 -->",
    "",
    "插件把事件发到消息总线（pa-agentmsg），总线按订阅唤醒常驻助理。",
    "",
    "| 事件 | 发布方 | 唤醒 | 阶段 |",
    "|---|---|---|---|",
    ...rows.map((r) => `| ${r.join(" | ")} |`),
    "",
    "## 不走事件的消息",
    "",
    ...userWords.map((f) => `- 用户的话：${f.from.replace("_", "-")} 调用总线，直接进主 PA 的收件箱。`),
    ...(manifest.edges ?? []).filter((e) => e.from.startsWith("agent_") && e.to.startsWith("agent_")).map((e) => `- ${node(e.from)?.label} → ${node(e.to)?.label}：${e.contract}`),
    ...(facts.delegateTools.length ? [`- 主 PA → 子助理：用 ${list(facts.delegateTools.map((t) => `\`${t}\``))} 委派任务`] : []),
    "",
  ].join("\n");
}

/** Only the parts this script owns, in a stable order, so two graphs can be compared. */
export function normalize(graph) {
  const pick = (n) => ({
    id: n.id, label: n.label, status: n.status, type: n.type, stage: n.stage ?? "", spec: n.spec, role: n.role ?? "",
    impl: n.impl ?? "", verify: n.verify?.level ?? "", file_path: n.file_path ?? "",
    children: (n.children ?? []).map(pick), inner_edges: n.inner_edges ?? [],
    entry_children: n.entry_children ?? [], exit_children: n.exit_children ?? [],
  });
  const edge = (e) => ({ from: e.from, to: e.to, kind: e.kind ?? "primary", dep: !!e.dep, contract: e.contract });
  return {
    nodes: graph.nodes.map(pick).sort((a, b) => a.id.localeCompare(b.id)),
    edges: graph.edges.map(edge).sort((a, b) => `${a.from} ${a.to}`.localeCompare(`${b.from} ${b.to}`)),
  };
}

/** Human-readable differences between the graph on disk and the one the code describes. */
export function diff(actual, expected) {
  const a = normalize(actual), e = normalize(expected), out = [];
  const byId = (xs) => new Map(xs.map((x) => [x.id, x]));
  const an = byId(a.nodes), en = byId(e.nodes);
  for (const [id, n] of en) {
    if (!an.has(id)) out.push(`图里少了节点 ${id}（${n.label}）`);
    else if (JSON.stringify(an.get(id)) !== JSON.stringify(n)) {
      const fields = Object.keys(n).filter((k) => JSON.stringify(an.get(id)[k]) !== JSON.stringify(n[k]));
      out.push(`节点 ${id} 的 ${fields.join("、")} 和代码不一致`);
    }
  }
  for (const id of an.keys()) if (!en.has(id)) out.push(`图里多了节点 ${id}`);
  const key = (x) => `${x.from} → ${x.to}`;
  const ae = new Map(a.edges.map((x) => [key(x), x])), ee = new Map(e.edges.map((x) => [key(x), x]));
  for (const [k, x] of ee) {
    if (!ae.has(k)) out.push(`图里少了连线 ${k}：${x.contract}`);
    else if (JSON.stringify(ae.get(k)) !== JSON.stringify(x)) out.push(`连线 ${k} 和代码不一致：应为「${x.contract}」`);
  }
  for (const k of ae.keys()) if (!ee.has(k)) out.push(`图里多了连线 ${k}`);
  return out;
}

function archCli(dir, args) {
  const r = spawnSync("python3", [join(dir, "scripts/arch_cli.py"), ...args], { cwd: resolve(dir, ".."), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`arch ${args.join(" ")} 失败：${r.stderr || r.stdout}`);
  return r.stdout;
}

export function write(dir, built = generate()) {
  if (built.problems.length) throw new Error(`代码和 arch/manifest.yml 对不上：\n- ${built.problems.join("\n- ")}`);
  const file = join(dir, "graph.json");
  const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { step: 0 };
  if (!diff(old, built).length) return false;
  const graph = { ...old, step: (old.step ?? 0) + 1, topology: "pipeline", nodes: built.nodes, edges: built.edges };
  writeFileSync(file, JSON.stringify(graph, null, 2) + "\n");
  archCli(dir, ["export-ui"]);
  return true;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const dirs = args.flatMap((a, i) => (args[i - 1] === "--arch" ? [resolve(a)] : []));
  const targets = dirs.length ? dirs : defaultArchDirs.filter(existsSync);
  const built = generate();
  if (built.problems.length) throw new Error(`代码和 arch/manifest.yml 对不上：\n- ${built.problems.join("\n- ")}`);
  writeFileSync(snapshotFile, JSON.stringify({ nodes: built.nodes, edges: built.edges }, null, 2) + "\n");
  const events = eventCatalog(built);
  writeFileSync(eventsFile, events);
  for (const dir of targets) {
    writeFileSync(join(dir, "events.md"), events);
    console.log(`${dir}: ${write(dir, built) ? "已重建" : "没有变化"}`);
  }
}
