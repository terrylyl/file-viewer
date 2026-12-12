import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const app = ["shared/issues", "shared/filters", "shared/column-profile", "app/state", "app/row-store", "app/visible-rows", "app/filtering", "app/profile", "app/view-query", "app/columns", "app/dataset", "app/dataset-summary"]
  .map((name) => readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8")).join("\n\n");

function createWorkspace() {
  const replies = [];
  const context = vm.createContext({
    document: {
      getElementById: () => ({ style: {}, classList: { remove() {}, toggle() {}, contains: () => false }, appendChild() {} }),
      createElement: () => ({}),
    },
    window: { matchMedia: () => ({ matches: false }) },
    LAYOUT_QUERIES: { desktop: "(min-width: 981px)" },
    queueMicrotask,
    columnFilterMenu: { close() {}, onValuesReply(...args) { replies.push(args); } },
    canRunLargeExpensiveOperation: () => true,
    getDatasetRecoveryKey: (file) => file?.name || "",
    formatBytes: String,
  });
  vm.runInContext(app, context);
  for (const name of [
    "setMobileToolsExpanded", "clearAllColumnFilters", "invalidateColumnValueCache", "invalidateColumnProfileCache",
    "clearSelectionToSelected", "normalizeSelectionForCurrentView", "updateSearchColumns", "renderColumnPopover",
    "renderColumnOverview", "renderFilteredRowStats", "updateExportPanel", "renderGrid", "renderDetail", "checkForRecoveryDraft",
    "setProgress", "finishWorkspaceReveal", "beginWorkspaceReveal",
  ]) context[name] = () => {};
  return { context, replies, ...vm.runInContext("({ state, els, visibleRows })", context) };
}

test("an empty sheet replaces the old visible rows and selection without waiting for a worker", () => {
  const { context, state, els, visibleRows } = createWorkspace();
  state.headers = ["Old"];
  state.rows = [["first"], ["second"]];
  visibleRows.replace([1, 0], false);
  state.selected = { rowIndex: 1, columnIndex: 0 };
  let terminated = false;
  state.queryWorker = { terminate() { terminated = true; } };
  context.setDataset({ headers: ["Empty sheet"], rows: [] });
  assert.equal(visibleRows.length, 0);
  assert.equal(state.selected, null);
  assert.equal(els.rightStatus.textContent, "0 / 0 行 · 1 列");
  assert.ok(terminated);
  assert.ok(els.exportMenuButton.disabled);
  assert.ok(els.clipboardImportButton.disabled, "a header-only sheet still occupies the workspace");
});

function prepareQuery(workspace) {
  const { state, els } = workspace;
  state.rows = [["discard"], ["keep"]];
  state.headers = ["Name"];
  els.searchInput.value = "keep";
  els.searchColumnSelect.value = "0";
  els.matchedOnlyInput.checked = true;
}

test("a query worker startup failure falls back to the existing in-memory query", () => {
  const workspace = createWorkspace();
  const { context, els, state, visibleRows } = workspace;
  prepareQuery(workspace);
  context.createQueryWorker = () => { throw new Error("worker cannot start"); };
  context.startDatasetView();
  assert.deepEqual([...visibleRows], [1]);
  assert.equal(state.queryWorker, null);
  assert.match(els.leftStatus.textContent, /worker cannot start/);
});

test("a failed inline worker construction releases the object URL", () => {
  const { context } = createWorkspace();
  const revoked = [];
  context.Blob = Blob;
  context.URL = {
    createObjectURL: () => "blob:test-worker",
    revokeObjectURL: (url) => revoked.push(url),
  };
  context.Worker = class {
    constructor() { throw new Error("worker cannot start"); }
  };
  assert.throws(() => context.createQueryWorker(), /worker cannot start/);
  assert.deepEqual(revoked, ["blob:test-worker"]);
});

test("a stopped ordinary query worker releases column scans and ignores late results", () => {
  const workspace = createWorkspace();
  const { context, els, state, visibleRows, replies } = workspace;
  prepareQuery(workspace);
  const pendingLocalScans = [];
  context.window.setTimeout = (callback) => pendingLocalScans.push(callback);
  state.detailMode = "profile";
  state.profileColumnIndex = 0;
  context.renderColumnProfile = () => context.requestColumnProfile(0);
  context.renderDetail = () => { els.leftStatus.textContent = "selected row status"; };
  const worker = {
    postMessage() {},
    terminate() { this.stopped = true; },
  };
  context.createQueryWorker = () => worker;
  context.startDatasetView();
  worker.onmessage({ data: { version: state.queryRowsVersion, type: "ready" } });
  context.requestColumnUniqueValues(0);
  context.requestColumnProfile(0);
  assert.equal(state.columnValuePending.size, 1);
  assert.equal(state.columnProfilePending.size, 1);
  const obsoleteProfileToken = state.columnProfileTokens.get("0");
  worker.onerror({ message: "worker stopped" });
  assert.equal(state.columnValuePending.size, 0);
  assert.notEqual(state.columnProfileTokens.get("0"), obsoleteProfileToken);
  assert.equal(pendingLocalScans.length, 1);
  pendingLocalScans[0]();
  assert.equal(state.columnProfilePending.size, 0);
  assert.equal(state.columnProfileCache.get("0").rowCount, 2);
  assert.deepEqual(replies, [[0, undefined]]);
  assert.deepEqual([...visibleRows], [1]);
  assert.equal(state.queryWorker, null);
  assert.ok(worker.stopped);
  assert.match(els.leftStatus.textContent, /worker stopped/);
  worker.onmessage({ data: { version: state.queryRowsVersion, token: state.queryToken, type: "query-complete", result: {
    viewIndices: [0], matchedRows: [],
  } } });
  assert.deepEqual([...visibleRows], [1]);
});

test("a queued indexed scan error cannot update a replacement session", async () => {
  const { context, replies, state } = createWorkspace();
  state.largeData = { workerError: new Error("indexed worker stopped") };
  state.largeDataWorker = {};

  context.requestColumnUniqueValues(0);
  state.largeData = { workerError: null };
  await Promise.resolve();
  assert.deepEqual(replies, []);
});

test("resetting a workbook releases the worker and clears the previous sheet picker", () => {
  const { context, state, els } = createWorkspace();
  let terminated = 0;
  state.excelWorker = { terminate() { terminated += 1; } };
  context.updateSheetSelect(["A", "B"], "B");
  assert.equal(els.sheetSelect.value, "B");
  assert.equal(els.sheetSelect.disabled, false);
  context.resetExcelWorkbook();
  context.resetExcelWorkbook();
  assert.equal(terminated, 1);
  assert.equal(state.excelWorker, null);
  assert.equal(state.excelSheetNames.length, 0);
  assert.equal(state.activeSheetName, "");
  assert.equal(els.sheetSelect.disabled, true);
  assert.equal(els.sheetSelectLabel.hidden, true);
});
