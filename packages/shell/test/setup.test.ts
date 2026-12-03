import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../../..");
const paScript = join(root, "bin/pa.mjs");

function runSetup(runDir: string, envFile: string) {
  return spawnSync(process.execPath, [paScript, "setup"], {
    env: { ...process.env, PA_RUN: runDir, PA_ENV: envFile },
    encoding: "utf8",
  });
}

test("setup 替换运行 profile 里失效或指向旧目录的 node_modules 软链接", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "pa-setup-symlink-"));
  const runDir = join(dir.path, "run");
  const profile = join(runDir, "home/profiles/pa");
  const envFile = join(dir.path, ".env");
  const nm = join(profile, "node_modules");
  const expected = join(root, "node_modules");

  mkdirSync(profile, { recursive: true });
  symlinkSync("/nonexistent/old-host/pa-app/node_modules", nm);

  const first = runSetup(runDir, envFile);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(lstatSync(nm).isSymbolicLink(), true);
  assert.equal(resolve(profile, readlinkSync(nm)), expected);

  // Valid symlink pointing to a different directory should also be repointed.
  const otherDir = join(dir.path, "other-node-modules");
  mkdirSync(otherDir);
  const secondDir = join(dir.path, "run2");
  const profile2 = join(secondDir, "home/profiles/pa");
  const nm2 = join(profile2, "node_modules");
  mkdirSync(profile2, { recursive: true });
  symlinkSync(otherDir, nm2);

  const second = runSetup(secondDir, envFile);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(resolve(profile2, readlinkSync(nm2)), expected);

  // Re-running setup when symlink already points to expected target remains idempotent.
  const third = runSetup(runDir, envFile);
  assert.equal(third.status, 0, third.stderr);
  assert.equal(resolve(profile, readlinkSync(nm)), expected);
});

test("setup 拒绝并保留复制过来的 node_modules 目录或文件", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "pa-setup-copy-"));
  const envFile = join(dir.path, ".env");
  for (const kind of ["directory", "file"]) {
    const runDir = join(dir.path, kind);
    const profile = join(runDir, "home/profiles/pa");
    const nm = join(profile, "node_modules");
    const copied = kind === "directory" ? join(nm, "copied-dependency") : nm;
    mkdirSync(kind === "directory" ? nm : profile, { recursive: true });
    writeFileSync(copied, "keep me");

    const result = runSetup(runDir, envFile);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(nm));
    assert.match(result.stderr, /请先移走或删除/);
    assert.equal(readFileSync(copied, "utf8"), "keep me");
  }
});
