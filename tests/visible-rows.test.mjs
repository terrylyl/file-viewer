import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const app = new URL("../src/app/", import.meta.url);
const source = readFileSync(new URL("visible-rows.js", app), "utf8");

function createVisibleRows() {
  return vm.runInNewContext(`${source}\nvisibleRows;`);
}

test("visible rows preserve result order and expose only copies for range reads", () => {
  const view = createVisibleRows();
  const result = [7, 2, 9];
  result.indexOf = () => assert.fail("ordinary view should use the position map");
  view.replace(result, false);
  assert.deepEqual([...view], [7, 2, 9]);
  assert.equal(view.length, 3);
  assert.equal(view.at(0), 7);
  assert.equal(view.at(3), undefined);
  assert.equal(view.positionOf(9), 2);
  assert.equal(view.positionOf(1), -1);
  const range = view.slice(0, 2);
  range[0] = 42;
  assert.equal(view.at(0), 7);
  assert.equal(Reflect.set(view, "length", 0), false);
});

test("indexed rows memoize sparse lookups and discard positions when replaced", () => {
  const view = createVisibleRows();
  const rows = Uint32Array.of(17, 8, 21);
  let searches = 0;
  rows.indexOf = (rowIndex) => {
    searches += 1;
    return Uint32Array.prototype.indexOf.call(rows, rowIndex);
  };
  rows.forEach = () => assert.fail("indexed view must not map every row");
  view.replace(rows, true);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.equal(view.positionOf(8), 1);
    assert.equal(view.positionOf(42), -1);
  }
  assert.equal(searches, 2);
  assert.deepEqual(view.slice(0, 1), Uint32Array.of(17));
  view.replace(Uint32Array.of(8, 17), true);
  assert.equal(view.positionOf(8), 0);
  view.replace(null, false);
  assert.equal(view.length, 0);
  assert.equal(view.positionOf(8), -1);
});

test("only the query coordinator replaces the visible row sequence", () => {
  const writers = readdirSync(app).filter((name) => name.endsWith(".js") &&
    /\bvisibleRows\.replace\(/.test(readFileSync(new URL(name, app), "utf8")));
  assert.deepEqual(writers, ["view-query.js"]);
});
