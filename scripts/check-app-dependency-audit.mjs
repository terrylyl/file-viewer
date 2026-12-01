import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const parserPath = process.argv[2];
if (!parserPath) throw new Error("Usage: node scripts/check-app-dependency-audit.mjs <typescript.js>");

const audit = fileURLToPath(new URL("audit-app-dependencies.mjs", import.meta.url));
const fixture = mkdtempSync(join(tmpdir(), "file-viewer-audit-fixture-"));
const sharedSource = join(fixture, "src/shared/references.js");

function runAudit(expectedStatus) {
  const result = spawnSync(process.execPath, [audit, resolve(parserPath), "--graph"], { cwd: fixture, encoding: "utf8" });
  assert.equal(result.status, expectedStatus, result.error?.message || result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

try {
  mkdirSync(join(fixture, "src/app"), { recursive: true });
  mkdirSync(join(fixture, "src/shared"));
  writeFileSync(join(fixture, "src/app/main.js"), `
    function entryFunction() {}
    function entryWindowFunction() {}
    function entrySelfFunction() {}
    function shadowedFunction() {}
    var entryData = 1;
    const entryLexical = 2;
    const entryDefault = 3;
  `);
  writeFileSync(sharedSource, `
    function useLocalObjects(window, self, globalThis) {
      window.shadowedFunction();
      self["shadowedFunction"]();
      globalThis.shadowedFunction();
    }
    globalThis.entryLexical;
    ({ entryFunction: "entryFunction" });
  `);
  assert.deepEqual(runAudit(0).edges, []);

  appendFileSync(sharedSource, `
    globalThis["entryFunction"]();
    globalThis.entryData;
    window.entryWindowFunction();
    self["entrySelfFunction"]();
    let selected;
    ({ selected = entryDefault } = {});
  `);
  const expected = [{
    from: "src/shared/references.js",
    to: "src/app/main.js",
    symbols: ["entryData", "entryDefault", "entryFunction", "entrySelfFunction", "entryWindowFunction"],
    cyclic: false,
  }];
  const report = runAudit(1);
  assert.deepEqual(report.sharedToApp, expected);
  assert.deepEqual(report.entryImports, expected);
  writeFileSync(join(fixture, "src/app/grid.js"), "function repaint() {}\n");
  writeFileSync(join(fixture, "src/app/row-store.js"), "function readRow() { repaint(); }\n");
  assert.deepEqual(runAudit(1).rowStoreToWorkflow, [{
    from: "src/app/row-store.js", to: "src/app/grid.js", symbols: ["repaint"], cyclic: false,
  }]);
  console.log("Dependency audit fixtures passed.");
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
