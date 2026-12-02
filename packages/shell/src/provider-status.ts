import type { Context } from "@deepseek-ai/cordis";
import { credentialKeyId, credentialRef } from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-settings";

export async function configuredProviders(ctx: Context) {
  const credentials = ctx.get("credentials");
  const llm = ctx.get("llm");
  if (!credentials || !llm) return [];
  const profiles = ctx.get("settings")?.describe({ redactSecrets: true }) ?? [];
  const providers = new Map<string, { id: string; label: string; kind: string }>();
  const names = new Map(llm.listProviders().map(provider => [provider.id, provider.name]));
  const flows = new Map(ctx.get("authorization")?.list().map(flow => [flow.key, flow.label]));
  for (const record of await credentials.listRecords()) {
    const id = credentialKeyId(record.key);
    const label = flows.get(record.key) ?? names.get(id);
    if (label) providers.set(id, { id, label, kind: record.kind === "grant" ? "已登录" : "密钥" });
  }
  const configured = await Promise.all(llm.listConfigurableProviders().map(async provider => {
    let profile: unknown = profiles.find(ns => ns.ns === provider.settingsNs)?.value;
    for (const path of provider.settingsPath) {
      profile = profile && typeof profile === "object" ? Reflect.get(profile, path) : undefined;
    }
    const ref = profile && typeof profile === "object" ? Reflect.get(profile, "apiKeyEnv") : undefined;
    const refs = typeof ref === "string" && ref ? [ref] : provider.nativeAuth?.env ?? [];
    const authenticated = (await Promise.all(refs.map(key => credentials.describe(credentialRef(key)).then(view => view.configured, () => false)))).some(Boolean);
    return authenticated ? { id: provider.provider, label: provider.displayName, kind: "密钥" } : undefined;
  }));
  for (const provider of configured) if (provider && !providers.has(provider.id)) providers.set(provider.id, provider);
  return [...providers.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function installProviderStatus(ctx: Context) {
  ctx.inject(["webServer", "connection"], child => child.effect(() => child.webServer.register({
    kind: "exact", path: "/pa-shell/providers",
    async handler(req, res) {
      const connection = Reflect.get(child, "connection");
      const rejected = connection.requestRejection(req);
      if (rejected) { res.statusCode = rejected; res.end(); return; }
      if (req.method !== "GET") { res.statusCode = 405; res.end(); return; }
      const providers = await configuredProviders(child);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(providers));
    },
  })));
}
