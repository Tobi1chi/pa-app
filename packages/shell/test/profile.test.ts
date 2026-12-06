import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../../..");

// 发行配置走 @pa-app/shell 的 bundle 层，profile 自己的 patch 只放网页设置，所以重启后网页设置还在，发行配置也照样生效。
test("网页设置写在用户层，压过发行配置且不影响其他发行条目", () => {
  assert.equal(realpathSync(join(root, "packages/shell/assembly.patch.yml")), realpathSync(join(root, "profile/cordis.patch.yml")));
  const home = mkdtempSync(join(tmpdir(), "pa-profile-")), profile = join(home, "profiles/pa");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "package.json"), JSON.stringify({ name: "pa", private: true, dependencies: {}, dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@pa-ui/dsh", "@pa-app/shell"] } } }));
  writeFileSync(join(profile, "cordis.yml"), "[]\n");
  writeFileSync(join(profile, "cordis.patch.yml"), "- id: pa-ui\n  config:\n    agentName: 小橘\n");
  symlinkSync(join(root, "node_modules"), join(profile, "node_modules"));
  const r = spawnSync(join(root, "node_modules/.bin/dsh"), ["--profile", "pa", "--dump-config"], {
    encoding: "utf8", env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1", PA_MAIN_MODEL: "deepseek-official/deepseek-flash" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /- id: pa-ui\n(?:.*\n)*?\s+agentName: 小橘/);
  assert.match(r.stdout, /- id: session-log-deepseek\n(?:.*\n)*?\s+enabled: false/);
  assert.match(r.stdout, /- id: preset-coding\n(?:.*\n)*?\s+id: coding/);
  assert.match(r.stdout, /- id: tool-coding\n(?:.*\n)*?\s+toolName: coding/);
});
