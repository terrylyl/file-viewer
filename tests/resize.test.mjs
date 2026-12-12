import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

test("column drag commits the last pointer position and releases capture", () => {
  const state = { columnWidths: [120, 160], visibleColumns: [true, true], columnOrder: [0, 1] };
  const header = { style: {} };
  const headerRow = { style: {}, querySelector: () => header };
  let capture = null;
  const handle = {
    dataset: { column: "1" },
    setPointerCapture(id) { capture = id; },
    hasPointerCapture(id) { return capture === id; },
    releasePointerCapture() { capture = null; },
  };
  const context = vm.createContext({
    state, getVisibleColumnIndexes: () => state.columnOrder, els: { headerRow }, document: { body: { style: {}, classList: { remove() {} } } },
    MIN_COL_WIDTH: 50, MAX_COL_WIDTH: 500, ROW_NUMBER_WIDTH: 40,
  });
  for (const name of ["table", "resize"]) {
    vm.runInContext(readFileSync(new URL(`../src/app/${name}.js`, import.meta.url), "utf8"), context);
  }
  let renders = 0;
  context.renderRowsOnly = () => { renders += 1; };
  context.startResize({
    button: 0, currentTarget: handle, pointerId: 1, clientX: 100,
    preventDefault() {}, stopPropagation() {},
  });
  assert.equal(capture, 1);
  context.stopResize({ type: "pointerup", pointerId: 2, clientX: 300 });
  assert.equal(capture, 1);
  context.stopResize({ type: "pointerup", pointerId: 1, clientX: 130 });
  assert.deepEqual(state.columnWidths, [120, 190]);
  assert.equal(header.style.flex, "0 0 190px");
  assert.equal(headerRow.style.width, "350px");
  assert.equal(renders, 1);
  assert.equal(capture, null);
  assert.equal(state.resize, null);
});
