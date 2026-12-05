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

const ROLE = {
  core: "核心逻辑，不依赖 DSH",
  dsh: "DSH 插件适配层：注册工具、挂钩子、提供服务",
  providers: "可替换的外部实现（模型、厂商接口）",
  conformance: "契约测试与假实现",
  connectors: "来源连接器",
  cli: "命令行",
  shell: "发行组装层",
};
const list = (items) => items.join("、");

/** The graph as the code and manifest describe it. Pure: same inputs, same graph. */
export function generate(facts = extract(), manifest = readYaml(join(root, "arch/manifest.yml"))) {
  const problems = [];
  const stageIndex = new Map(manifest.stages.map((s, i) => [s, i]));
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

  // Edges: one per ordered pair; a pair used both ways becomes one bidirectional edge.
  // A pair that only carries service calls is a dependency (`dep`), drawn apart from
  // the paths messages and events travel, unless the manifest lists it in flowCalls.
  const ids = new Set(nodes.map((n) => n.id));
  const pairs = new Map();
  const add = (from, to, contract, kind = "primary", dep = false) => {
    if (!ids.has(from) || !ids.has(to)) { problems.push(`连线 ${from} → ${to} 指向不存在的节点。`); return; }
    const key = `${from}\u0000${to}`;
    if (!pairs.has(key)) pairs.set(key, { from, to, kind, dep: true, contracts: [] });
    const p = pairs.get(key);
    p.contracts.push(contract);
    p.dep &&= dep;
  };
  const flows = new Map((manifest.flowCalls ?? []).map((f) => [`${f.from}\u0000${f.to}`, f]));
  const busId = moduleNode.get("pa-agentmsg");
  for (const mod of facts.modules) {
    const from = moduleNode.get(mod.id);
    if (!from) continue;
    const provider = new Map(facts.modules.flatMap((m) => m.provides.map((s) => [s, moduleNode.get(m.id)])));
    for (const s of mod.uses) {
      const to = provider.get(s), flow = flows.get(`${from}\u0000${to}`);
      if (flow) { flow.seen = true; add(from, to, `${flow.contract}（调用 ${s}）`); }
      else add(from, to, `调用 ${s}`, "primary", true);
    }
    if (mod.publishes.length && from !== busId) add(from, busId, `发布事件 ${list(mod.publishes)}`);
  }
  for (const a of agentSpecs) {
    const inbox = [...(a.main ? ["用户的话"] : []), ...a.subscribes, "其他助理的消息"];
    if (facts.agents.some((x) => x.key === a.key)) add(busId, a.id, `收件箱：${list(inbox)}`);
    const byOwner = new Map();
    for (const t of a.tools) {
      const o = owner.get(t);
      if (!o) { problems.push(`${a.key} 用的工具 ${t} 找不到是谁注册的。`); continue; }
      if (!byOwner.has(o)) byOwner.set(o, []);
      byOwner.get(o).push(t);
    }
    for (const [o, tools] of byOwner) add(a.id, o, `工具 ${list(tools)}`);
  }
  for (const e of manifest.edges ?? []) add(e.from, e.to, e.contract, e.kind ?? "primary");
  for (const f of flows.values()) if (!f.seen) problems.push(`manifest 的 flowCalls 里 ${f.from} → ${f.to} 在代码里没有对应的服务调用。`);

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

  const order = (n) => (n.stage ? stageIndex.get(n.stage) + 1 : 0);
  nodes.sort((a, b) => order(a) - order(b) || (a.status === "fog") - (b.status === "fog"));
  return { nodes, edges, problems };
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
  for (const dir of targets) console.log(`${dir}: ${write(dir, built) ? "已重建" : "没有变化"}`);
}
