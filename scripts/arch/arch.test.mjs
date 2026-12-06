// The architecture graph must say what the code does. Fails when a plugin, package, service, tool, event or agent
// changed without `node scripts/arch/build.mjs`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { test } from "node:test";
import { defaultArchDirs, diff, eventCatalog, eventsFile, generate, snapshotFile } from "./build.mjs";
import { root } from "./extract.mjs";

const built = generate();
const drift = (file) => diff(JSON.parse(readFileSync(file, "utf8")), built);

test("code and arch/manifest.yml agree", () => {
  assert.deepEqual(built.problems, []);
});

test("arch/graph.json matches the code", () => {
  assert.deepEqual(drift(snapshotFile), [], "改完代码请跑 node scripts/arch/build.mjs");
});

test("arch/events.md matches the code", () => {
  assert.equal(readFileSync(eventsFile, "utf8"), eventCatalog(built), "改完代码请跑 node scripts/arch/build.mjs");
});

for (const dir of defaultArchDirs.filter((d) => existsSync(d))) {
  test(`${relative(root, dir)} matches the code`, () => {
    assert.deepEqual(drift(`${dir}/graph.json`), [], "改完代码请跑 node scripts/arch/build.mjs");
  });
}
