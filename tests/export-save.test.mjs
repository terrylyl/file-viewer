import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const app = ["file-io", "export"].map((name) =>
  readFileSync(new URL(`../src/app/${name}.js`, import.meta.url), "utf8"),
).join("\n\n");

function createExport(format, picker) {
  const calls = [];
  const els = { exportFormatSelect: { value: format }, leftStatus: {} };
  const context = vm.createContext({
    Blob,
    els,
    window: { showSaveFilePicker: picker },
    visibleRows: [0],
    state: { rows: [["one"]], headers: ["value"], file: { name: "test.csv" } },
    isCurrentLoad: () => true,
    isLargeDataMode: () => false,
    getVisibleColumnIndexes: () => [0],
    escapeCsv: String,
  });
  vm.runInContext(app, context);
  context.getFilteredExportRowGroups = () => [[0]];
  context.exportXlsxInWorker = async () => new Uint8Array([1, 2]);
  context.showToast = (message) => calls.push(["toast", message]);
  context.closeExportPopover = () => calls.push(["close"]);
  context.downloadText = () => calls.push(["download"]);
  context.downloadBinaryFile = () => calls.push(["download"]);
  return { context, calls, els };
}

for (const format of ["csv", "xlsx"]) {
  test(`cancelling a ${format} save picker does not report a successful export`, async () => {
    const abort = new DOMException("Picker cancelled", "AbortError");
    const { context, calls, els } = createExport(format, async () => { throw abort; });
    await context.exportFilteredTable();
    assert.equal(els.leftStatus.textContent, "已取消导出");
    assert.deepEqual(calls, []);
  });
}

test("a successful CSV save reports completion after closing the target", async () => {
  const { context, calls, els } = createExport("csv", async () => ({
    createWritable: async () => ({
      async write(blob) { calls.push(["write", await blob.text()]); },
      async close() { calls.push(["file-close"]); },
    }),
  }));
  await context.exportFilteredTable();
  assert.equal(els.leftStatus.textContent, "已导出 1 行 CSV");
  assert.deepEqual(calls, [["write", "value\r\none"], ["file-close"], ["close"], ["toast", "已导出 1 行 CSV"]]);
});

test("cancelling an individual picker stops the rest of a split export", async () => {
  let picks = 0;
  const { context, calls, els } = createExport("csv", async () => {
    picks += 1;
    throw new DOMException("Picker cancelled", "AbortError");
  });
  context.getFilteredExportRowGroups = () => [[0], [0]];
  await context.exportFilteredTable();
  assert.equal(picks, 1);
  assert.equal(els.leftStatus.textContent, "已取消导出");
  assert.deepEqual(calls, []);
});
