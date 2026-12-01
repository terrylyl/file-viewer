import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";

const buildScript = fileURLToPath(new URL("../scripts/build-single-html.mjs", import.meta.url));

function createBuildFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "file-viewer-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ["index.template.html", "sbom.cdx.json", "src", "vendor"]) {
    cpSync(new URL(`../${path}`, import.meta.url), join(cwd, path), { recursive: true });
  }
  return {
    read: (path) => readFileSync(join(cwd, path), "utf8"),
    write: (path, data) => writeFileSync(join(cwd, path), data),
    build: () => spawnSync(process.execPath, [buildScript], { cwd, encoding: "utf8" }),
  };
}

test("build inserts fragment text literally, including JavaScript replacement patterns", (t) => {
  const { read, write, build } = createBuildFixture(t);
  const source = "const BUILD_LITERAL_EXAMPLE = \"$& and $$\";";
  write("src/app/state.js", `${source}\n${read("src/app/state.js")}`);
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(read("index.html").includes(source));
});

test("changing layout breakpoints updates the generated stylesheet and app queries together", (t) => {
  const { read, write, build } = createBuildFixture(t);
  write("src/layout-breakpoints.json", JSON.stringify({ narrowMaxWidth: 1000, compactMaxWidth: 600 }));
  const result = build();
  assert.equal(result.status, 0, result.stderr);

  const html = read("index.html");
  const queries = JSON.parse(html.match(/const LAYOUT_QUERIES = Object\.freeze\(([^\n]+)\);/)?.[1]);
  assert.deepEqual(queries, {
    desktop: "(min-width: 1001px)",
    narrow: "(max-width: 1000px)",
    compact: "(max-width: 600px)",
    aboveCompact: "(min-width: 601px)",
  });
  for (const query of Object.values(queries)) assert.ok(html.includes(`@media ${query}`));
  assert.match(html, /const NARROW_LAYOUT_MAX_WIDTH = 1000;/);
  assert.doesNotMatch(html, /\((?:min|max)-width: (?:520|521|980|981)px\)|\/\*__LAYOUT_/);
});

test("build rejects missing, duplicate and unknown template slots", (t) => {
  const { read, write, build } = createBuildFixture(t);
  const template = read("index.template.html");
  const marker = "/*__APP_JS__*/";
  for (const [updated, error] of [
    [template.replace(marker, ""), /Missing template placeholder.*APP_JS/],
    [template.replace(marker, marker.repeat(2)), /Duplicate template placeholder.*APP_JS/],
    [template.replace(marker, "/*__UNRECOGNIZED__*/"), /Unknown template placeholder.*UNRECOGNIZED/],
  ]) {
    write("index.template.html", updated);
    const result = build();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
  }
});

test("build rejects a changed SheetJS asset against its recorded checksum", (t) => {
  const { read, write, build } = createBuildFixture(t);
  const path = "vendor/xlsx.full.min.js";
  write(path, `${read(path)}\n// modified\n`);
  const result = build();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SheetJS integrity check failed/);
});

test("shared fragments load independently in a classic script without host facilities", () => {
  const directory = new URL("../src/shared/", import.meta.url);
  for (const name of readdirSync(directory).filter((name) => name.endsWith(".js"))) {
    const source = readFileSync(new URL(name, directory), "utf8");
    const script = new Script(source, { filename: name });
    assert.doesNotThrow(() => script.runInNewContext());
  }
});

test("build rejects duplicate declarations in each assembled runtime scope", (t) => {
  const { read, write, build } = createBuildFixture(t);
  for (const [path, symbol, target] of [
    ["src/app/state.js", "getDataRow", "APP_JS"],
    ["src/workers/query-worker.js", "countColumnValues", "QUERY_WORKER"],
  ]) {
    const original = read(path);
    write(path, `function ${symbol}() {}\n${original}`);
    const result = build();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(target));
    assert.match(result.stderr, new RegExp(`Identifier '${symbol}' has already been declared`));
    write(path, original);
  }
});
