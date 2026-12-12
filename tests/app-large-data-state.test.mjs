import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

// 在 VM 中运行主线程数据与编辑逻辑，DOM、计时器、存储和 Worker 传输使用可控边界。
function extractFunctions(path, names) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  return names.map((name) => {
    const match = source.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, "m"));
    assert.ok(match, `${path} should define ${name}`);
    return match[0];
  }).join("\n\n");
}

function createLargeDataApp({ realEditRefresh = false } = {}) {
  const posted = [];
  const calls = [];
  const storage = new Map();
  const timers = new Map();
  let nextTimer = 0;
  const stub = (name) => (...args) => { calls.push([name, ...args]); };
  const worker = {
    postMessage: (message) => posted.push(JSON.parse(JSON.stringify(message))),
    terminate() { this.terminated = true; },
  };
  const context = {
    columnFilterMenu: { columnIndex: -1, refresh: stub("refreshColumnFilterMenu"), onValuesReply: stub("columnValuesReply") },
    LARGE_CELL_CACHE_MAX_BYTES: 1024 * 1024,
    LARGE_PREVIEW_CACHE_MAX_BYTES: 1024 * 1024,
    LARGE_EXPENSIVE_OPERATION_MAX_BYTES: Infinity,
    MAX_EDIT_HISTORY: 1000,
    RECOVERY_DRAFT_SESSION_PREFIX: "draft:",
    RECOVERY_DRAFT_DATABASE: "draft-database",
    RECOVERY_DRAFT_STORE: "draft-store",
    RECOVERY_DRAFT_SAVE_DELAY: 300,
    window: {
      setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
      addEventListener() {},
      removeEventListener() {},
    },
    queueMicrotask,
    clearTimeout: (id) => timers.delete(id),
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    els: { leftStatus: {}, cancelLoadButton: {}, columnFilterSummary: {}, recoveryDraftSummary: {}, recoveryDraftBackdrop: { classList: { contains: () => true } } },
    state: {
      headers: ["id", "note"],
      rows: { length: 3 },
      loadToken: 1,
      selected: { rowIndex: 0, columnIndex: 1 },
      visibleColumns: [true, true],
      columnOrder: [0, 1],
      customColumns: new Map([[1, { type: "add-derived", mode: "empty" }]]),
      editedCells: new Map(),
      cellVersions: new Map(),
      cellEditRevision: 0,
      cellMeta: new Map(),
      cellEdit: null,
      undoStack: [],
      redoStack: [],
      datasetRecoveryKey: "draft-key",
      pendingRecoveryDraft: null,
      recoveryDraftSaveTimer: 0,
      hasBeforeUnloadGuard: false,
      columnValueCache: new Map(),
      columnValuePending: new Set(),
      columnValueTokens: new Map(),
      columnValueTruncated: new Set(),
      columnValueTokenCounter: 0,
      columnProfileCache: new Map(),
      columnProfilePending: new Set(),
      columnProfileTokens: new Map(),
      columnProfileTokenCounter: 0,
      queryToken: 0,
    },
  };
  vm.createContext(context);
  vm.runInContext([
    extractFunctions("../src/app/state.js", ["isCurrentLoad", "getVisibleColumnIndexes", "isCustomColumn"]),
    extractFunctions("../src/app/dataset.js", ["beginLoad"]),
    readFileSync(new URL("../src/shared/cell-preview.js", import.meta.url), "utf8"),
    readFileSync(new URL("../src/shared/custom-columns.js", import.meta.url), "utf8"),
    ...["row-store", "large-data", "visible-rows", "table", "editing", "recovery-draft", "clipboard", "filtering", "view-query", "profile"].map((name) =>
      readFileSync(new URL(`../src/app/${name}.js`, import.meta.url), "utf8")),
  ].join("\n\n"), context);
  for (const name of [
    "invalidateColumnValueCache", "invalidateColumnProfileCache", "refreshIssuesAfterCellEdits",
    "closeManagedDialog", "refreshAfterCellValueBatchChange", "terminateQueryWorker", "renderColumnProfileError", "setProgress",
    "syncEditSummary", "renderGrid", "renderDetail", "selectCellRange", "focusOperationCell",
    "resetXlsxConversionOffer",
  ]) {
    if (realEditRefresh && name === "refreshAfterCellValueBatchChange") continue;
    context[name] = stub(name);
  }
  if (realEditRefresh) {
    for (const name of ["recomputeView", "updateFileStats", "renderModal"]) context[name] = stub(name);
  }
  const visibleRows = vm.runInContext("visibleRows", context);
  visibleRows.replace([0, 1, 2], true);
  context.initializeLargeDataWorker(worker, 3, {
    onMessage: context.applyIndexedSessionMessage,
    onFailure: context.reportIndexedSessionError,
  });
  const replyCell = (request, value, error = null) => worker.onmessage({ data: error
    ? { type: "error", token: request.token, message: error }
    : { type: "cell", token: request.token, cell: { rowIndex: request.rowIndex, columnIndex: request.columnIndex, value } } });
  const runTimers = () => {
    for (const [id, callback] of [...timers]) {
      timers.delete(id);
      callback();
    }
  };
  return { context, state: context.state, visibleRows, worker, posted, calls, storage, timers, replyCell, runTimers };
}

test("a failed indexed cell read settles only its own request and permits a retry", async () => {
  const { context, state, worker, posted, replyCell } = createLargeDataApp();
  state.queryToken = 1;
  const cell = context.requestLargeCell(0, 0);
  const row = context.requestLargeRows([1]);
  const preview = context.requestLargePreviews([2]);
  const mutation = context.runLargeDataMutation("patch-cells", { changes: [] });
  const outcomes = Promise.allSettled([cell, row, preview, mutation]);
  const [cellRequest, rowRequest, previewRequest, mutationRequest] = posted;
  assert.equal((await context.requestLargePreviews([2])).length, 0);
  assert.equal(posted.length, 4, "an already pending preview must not be sent again");

  replyCell(cellRequest, null, "cannot read cell");
  worker.onmessage({ data: { type: "rows", token: rowRequest.token, rows: [{ rowIndex: 1, row: ["one"] }] } });
  worker.onmessage({ data: { type: "previews", token: previewRequest.token, rows: [{ rowIndex: 2, row: ["two"] }] } });
  worker.onmessage({ data: { type: "patched", token: mutationRequest.token } });

  const settled = await outcomes;
  assert.deepEqual(settled.map(({ status }) => status), ["rejected", "fulfilled", "fulfilled", "fulfilled"]);
  assert.equal(settled[3].value, true);
  assert.match(settled[0].reason.message, /cannot read cell/);
  assert.equal(context.els.leftStatus.textContent, undefined);
  assert.equal(state.largeData.pendingPreviewRows.size, 0);
  const retry = context.requestLargeCell(0, 0);
  replyCell(posted.at(-1), "zero");
  assert.equal((await retry).value, "zero");
});

test("ordinary custom columns materialize values and preserve copied Excel metadata", async () => {
  const { context, state } = createLargeDataApp();
  state.largeData = null;
  state.rows = [["1", "first"], ["2", "second"]];
  state.cellMeta.set("0:1", { type: "string" });
  vm.runInContext(["../src/shared/custom-columns.js", "../src/app/columns.js"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n"), context);
  context.registerAppendedColumn = (name) => state.headers.push(name);
  context.closeAddColumnPopover = () => {};
  context.closeConcatenateColumnPopover = () => {};
  context.saveConcatenateScheme = () => {};

  await context.addDerivedColumn({ name: "Copy", mode: "copy", sourceColumnIndex: 1 });
  await context.addDerivedColumn({ name: "Sequence", mode: "sequence" });
  await context.addDerivedColumn({ name: "Constant", mode: "constant", constantValue: 0 });
  await context.addConcatenatedColumn({ name: "Combined", items: [
    { columnIndex: 3, alias: "Row" }, { columnIndex: 2, alias: "Copy" },
  ] });
  assert.deepEqual(state.rows.map((row) => row.slice(2, 5)), [["first", "1", "0"], ["second", "2", "0"]]);
  const expected = "# Row\n```markdown\n1\n```\n\n# Copy\n```markdown\nfirst\n```";
  assert.equal(state.rows[0][5], expected);
  assert.equal(state.cellMeta.get("0:2").type, "string");
  assert.notEqual(state.cellMeta.get("0:2"), state.cellMeta.get("0:1"));
  state.rows[0][1] = "edited";
  assert.equal(state.rows[0][2], "first");
});

test("the grid identifies both indexed and edited preview samples as truncated", () => {
  const { context, state } = createLargeDataApp();
  const exact = "x".repeat(500);
  assert.equal(context.summarize(exact).isLong, false);
  state.largeData.previewCache.set(0, { row: ["1", "old"], lengths: [1, 3] });
  context.syncLargePreviewAfterCellChange(0, 1, exact + "extra");
  const sample = state.largeData.previewCache.get(0).row[1];
  assert.equal(sample.length, 501);
  assert.equal(context.summarize(sample).isLong, true);
});

test("indexed caches evict old rows and discard stale previews after a column change", async () => {
  const { context, state, worker, posted } = createLargeDataApp();
  context.LARGE_FULL_ROW_CACHE_MAX_BYTES = 128;
  context.LARGE_PREVIEW_CACHE_MAX_BYTES = 128;
  context.LARGE_CELL_CACHE_MAX_BYTES = 128;
  const data = state.largeData;
  for (let rowIndex = 0; rowIndex < 3; rowIndex++) {
    const value = String(rowIndex).repeat(30);
    context.cacheLargeFullRow(rowIndex, [value]);
    context.cacheLargePreview({ rowIndex, row: [value] });
    context.cacheLargeCell({ rowIndex, columnIndex: 0, value });
  }
  for (const key of ["rowCache", "previewCache", "cellCache"]) {
    assert.equal(data[key].size, 1);
    assert.ok(data[key + "Bytes"] <= 128);
  }
  assert.deepEqual([...data.rowCache.keys()], [2]);
  const pending = context.requestLargePreviews([0]);
  context.resetLargeColumnCaches();
  worker.onmessage({ data: { type: "previews", token: posted[0].token, rows: [{ rowIndex: 0, row: ["stale"] }] } });
  assert.equal((await pending).length, 0);
  for (const key of ["rowCache", "previewCache", "cellCache"]) {
    assert.equal(data[key].size, 0);
    assert.equal(data[key + "Bytes"], 0);
  }
});

test("starting another load terminates the indexed session and settles its outstanding requests", async () => {
  const { context, state, worker } = createLargeDataApp();
  const rows = context.requestLargeRows([0]);
  const pending = Promise.allSettled([rows, context.runLargeDataMutation("patch-cells", { changes: [] })]);
  const previousDataset = state.largeData;
  context.beginLoad();
  assert.equal(worker.terminated, true);
  assert.equal(state.largeData, null);
  const [read, mutation] = await pending;
  assert.equal(read.status, "rejected");
  assert.equal(mutation.value, false);
  assert.equal(previousDataset.pendingRequests.size, 0);
});

test("a stopped indexed worker releases column scans and rejects new requests without posting", async () => {
  const { context, state, posted, worker, calls } = createLargeDataApp();
  state.detailMode = "profile";
  state.profileColumnIndex = 1;
  context.requestColumnUniqueValues(1);
  context.requestColumnProfile(1);
  context.cacheLargeCell({ rowIndex: 2, columnIndex: 1, value: "cached" });
  const pendingRead = assert.rejects(context.requestLargeCell(0, 0), /worker stopped/);
  worker.onerror({ message: "worker stopped" });
  await pendingRead;
  assert.equal(context.isColumnValuePending(1), false);
  assert.equal(state.columnProfilePending.size, 0);
  assert.ok(calls.some(([action, column, error]) => action === "columnValuesReply" && column === 1 && error === "worker stopped"));
  assert.ok(calls.some(([action, error]) => action === "renderColumnProfileError" && error === "worker stopped"));
  const previousPosts = posted.length;
  await assert.rejects(context.requestLargeRows([0]), /worker stopped/);
  assert.equal((await context.requestLargeCell(2, 1)).value, "cached");
  context.requestColumnUniqueValues(1);
  context.requestColumnProfile(1);
  assert.equal(context.isColumnValuePending(1), true);
  assert.equal(state.columnProfilePending.size, 1);
  assert.equal(context.runQueryInWorker({}), true, "virtual rows must not fall back to a synchronous scan");
  await Promise.resolve();
  assert.equal(context.isColumnValuePending(1), false);
  assert.equal(state.columnProfilePending.size, 0);
  assert.match(context.els.leftStatus.textContent, /worker stopped/);
  assert.equal(posted.length, previousPosts);
});

test("ordinary column scans use the current query Worker version", () => {
  const { context, state, worker, posted } = createLargeDataApp();
  state.largeData = null;
  state.queryRowsVersion = 7;
  state.queryWorkerReadyVersion = 7;
  state.queryWorker = worker;
  context.requestColumnUniqueValues(1);
  context.requestColumnProfile(1);
  assert.deepEqual(posted, [
    { kind: "unique-values", version: 7, token: 1, columnIndex: 1 },
    { kind: "column-profile", version: 7, token: 1, columnIndex: 1 },
  ]);
});

test("indexed selection copy preserves reordered rows and columns in text and HTML", async () => {
  const { context, visibleRows, state, posted, worker } = createLargeDataApp();
  context.escapeHtml = String;
  state.selectionRange = { type: "all" };
  state.columnOrder = [1, 0];
  visibleRows.replace(Uint32Array.of(2, 0), true);
  const copying = context.getSelectionCopyPayload();
  assert.deepEqual([...posted[0].indices], [2, 0]);
  worker.onmessage({ data: { type: "rows", token: posted[0].token, rows: [
    { rowIndex: 0, row: ["1", "first"] }, { rowIndex: 2, row: ["3", "last"] },
  ] } });
  const payload = await copying;
  assert.equal(payload.plainText, "note\tid\r\nlast\t3\r\nfirst\t1");
  assert.match(payload.html, />last<.*>3<.*>first<.*>1</);
});

test("streaming CSV aborts when cells change between batches of the same dataset", async () => {
  const { context, state } = createLargeDataApp();
  vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
  state.file = { name: "active.csv" };
  context.escapeCsv = String;
  const events = [];
  context.openTextFileWritable = async () => ({ writable: {
    async write() { events.push("write"); },
    async close() { events.push("close"); },
    async abort() { events.push("abort"); },
  } });
  context.getLargeDataRows = async () => {
    context.setCellValue(0, 1, "changed", { previousValue: "original" });
    return [["1", "original"]];
  };
  await assert.rejects(context.exportFilteredCsv([0]), /数据已修改/);
  assert.deepEqual(events, ["write", "abort"]);
});

test("a dataset switch aborts an unfinished streaming export", async () => {
  const { context, state, posted } = createLargeDataApp();
  state.file = { name: "old.csv", size: 1 };
  vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
  const events = [];
  context.escapeCsv = String;
  context.openTextFileWritable = async () => ({ cancelled: false, writable: {
    async write(value) { events.push(["write", value]); },
    async close() { events.push(["close"]); },
    async abort() { events.push(["abort"]); },
  } });
  const exporting = context.exportFilteredCsv();
  const failure = assert.rejects(exporting, /数据集已更换/);
  await settleReads();
  assert.equal(posted[0].kind, "get-rows");
  context.beginLoad();
  await failure;
  assert.deepEqual(events.map(([event]) => event), ["write", "abort"]);
});

test("selection copy stops quietly if its original dataset is replaced", async () => {
  const { context, posted, calls } = createLargeDataApp();
  context.getSelectionEndpoints = () => null;
  context.copyClipboardPayload = () => calls.push(["writeClipboard"]);
  const copying = context.copySelection();
  assert.equal(posted[0].kind, "get-cell");
  context.beginLoad();
  assert.equal(await copying, false);
  assert.equal(context.els.leftStatus.textContent, undefined);
  assert.ok(!calls.some(([name]) => name === "writeClipboard"));
});

test("all parts of an export use the format selected when it started", async () => {
  const { context, calls } = createLargeDataApp();
  vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
  context.els.exportFormatSelect = { value: "xlsx" };
  context.getFilteredExportRowGroups = () => [[0], [1]];
  context.pickExportDirectory = async () => ({ directory: {}, cancelled: false });
  context.exportFilteredXlsx = async (rows) => {
    calls.push(["xlsx", ...rows]);
    context.els.exportFormatSelect.value = "csv";
  };
  context.exportFilteredCsv = async () => calls.push(["csv"]);
  context.closeExportPopover = () => {};
  context.showToast = () => {};
  await context.exportFilteredTable();
  assert.deepEqual(calls.filter(([name]) => name === "xlsx" || name === "csv"), [["xlsx", 0], ["xlsx", 1]]);
});

test("split export reads ranges in visible order from an indexed view", () => {
  const { context, visibleRows } = createLargeDataApp();
  visibleRows.replace(Uint32Array.of(8, 1, 6, 2), true);
  vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
  context.getExportSplitRanges = () => [{ start: 3, end: 4 }, { start: 1, end: 2 }];
  assert.deepEqual(Array.from(context.getFilteredExportRowGroups(), (rows) => [...rows]), [[6, 2], [8, 1]]);
});

test("split exports preserve the original column order and names across parts", async () => {
  for (const format of ["csv", "xlsx"]) {
    const { context, state } = createLargeDataApp();
    state.largeData = null;
    state.rows = [["1", "first"], ["2", "second"]];
    state.columnOrder = [1, 0];
    vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
    context.els.exportFormatSelect = { value: format };
    context.escapeCsv = String;
    context.getFilteredExportRowGroups = () => [[0], [1]];
    context.pickExportDirectory = async () => ({ directory: {} });
    const parts = [];
    function save(directory, name, content) {
      parts.push(content);
      state.columnOrder.reverse();
      state.visibleColumns[1] = false;
      state.headers[0] = "renamed";
    }
    context.saveTextFileToDirectory = (dir, name, chunks) => save(dir, name, chunks.join(""));
    context.exportXlsxInWorker = async (matrix) => matrix.map((row) => row.join(",")).join("\r\n");
    context.saveBinaryFileToDirectory = save;
    context.closeExportPopover = () => {};
    context.showToast = () => {};
    await context.exportFilteredTable();
    assert.deepEqual(parts, ["note,id\r\nfirst,1", "note,id\r\nsecond,2"], format);
  }
});

test("a sheet switch within one workbook cannot mix split export parts", async () => {
  const { context, state } = createLargeDataApp();
  state.largeData = null;
  state.rows = [["original 1"], ["original 2"]];
  state.headers = ["original header"];
  state.file = { name: "book.xlsx", size: 10 };
  state.visibleColumns = [true];
  state.columnOrder = [0];
  vm.runInContext(readFileSync(new URL("../src/app/export.js", import.meta.url), "utf8"), context);
  context.els.exportFormatSelect = { value: "csv" };
  context.escapeCsv = String;
  context.getFilteredExportRowGroups = () => [[0], [1]];
  context.pickExportDirectory = async () => ({ directory: {}, cancelled: false });
  const parts = [];
  context.saveTextFileToDirectory = async (directory, filename, chunks) => {
    parts.push([filename, [...chunks].join("")]);
    state.rows = [["replacement 1"], ["replacement 2"]];
    state.headers = ["new header"];
  };
  context.closeExportPopover = () => {};
  context.showToast = () => {};
  await context.exportFilteredTable();
  assert.deepEqual(parts, [["book-filtered_part1.csv", "original header\r\noriginal 1"]]);
});

test("restoring a draft in large-file mode reads the real original before writing an uncached row", async () => {
  const { context, state, posted, calls, replyCell } = createLargeDataApp();
  state.pendingRecoveryDraft = { key: "draft-key", changes: [{ rowIndex: 2, columnIndex: 1, value: "edited" }] };

  const restored = context.restoreRecoveryDraft();
  assert.deepEqual(posted, [{ kind: "get-cell", token: 1, rowIndex: 2, columnIndex: 1 }]);
  replyCell(posted[0], "original");
  await restored;

  assert.equal(context.getDataCellValue(2, 1), "edited");
  assert.equal(state.editedCells.get("2:1"), "original", "edit tracking must remember the value from the file");
  assert.equal(calls.filter(([name]) => name === "refreshAfterCellValueBatchChange").length, 1);
});

const settleReads = () => new Promise((resolve) => setImmediate(resolve));

test("draft writes and deletions wait for commit and continue after an aborted transaction", async () => {
  const { context, storage } = createLargeDataApp();
  const operations = [];
  const database = {
    transaction() {
      const transaction = {
        objectStore: () => ({
          put(draft) { operations.push({ operation: "put", value: draft, transaction }); return {}; },
          delete(key) { operations.push({ operation: "delete", value: key, transaction }); return {}; },
        }),
      };
      return transaction;
    },
    close() {},
  };
  context.window.indexedDB = {
    open() {
      const request = { result: database };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const draft = { key: "draft-key", version: 1, changes: [{ rowIndex: 0, columnIndex: 0, value: "draft" }] };
  context.persistRecoveryDraft(draft);
  context.clearRecoveryDraft(draft.key);
  assert.equal(storage.has("draft:draft-key"), false);
  await settleReads();
  assert.deepEqual(operations.map(({ operation }) => operation), ["put"]);
  operations[0].transaction.onabort();
  await settleReads();
  assert.deepEqual(operations.map(({ operation }) => operation), ["put", "delete"]);
  operations[1].transaction.oncomplete();
  await vm.runInContext("recoveryDraftWrites", context);
});

for (const failedRead of [0, 1]) {
  test(`draft restore keeps every saved edit when original read ${failedRead + 1} fails`, async () => {
    const { context, state, posted, storage, replyCell, runTimers } = createLargeDataApp();
    const draft = { key: "draft-key", changes: [
      { rowIndex: 0, columnIndex: 1, value: "edited first" },
      { rowIndex: 1, columnIndex: 1, value: "edited second" },
    ] };
    state.pendingRecoveryDraft = draft;
    storage.set("draft:draft-key", JSON.stringify(draft));
    const restored = context.restoreRecoveryDraft();
    if (failedRead === 1) {
      replyCell(posted[0], "original first");
      await settleReads();
    }
    runTimers();
    context.flushRecoveryDraft();
    assert.deepEqual(JSON.parse(storage.get("draft:draft-key") || "null"), draft, "waiting for originals must preserve the complete draft");
    if (posted[failedRead]) replyCell(posted[failedRead], null, "read failed");
    await restored;
    runTimers();
    assert.deepEqual(JSON.parse(storage.get("draft:draft-key")), draft);
    assert.equal(state.editedCells.size, 0, "a failed preflight must not apply a partial restore");
    assert.equal(state.pendingRecoveryDraft, draft, "the draft must remain available for retry");
    assert.match(context.els.leftStatus.textContent, /恢复草稿失败/);
  });
}

test("restoring multiple cells retains originals even when preflight evicts them from the cache", async () => {
  const { context, state, posted, replyCell, runTimers, storage } = createLargeDataApp();
  context.LARGE_CELL_CACHE_MAX_BYTES = 1;
  const original = "long original ".repeat(100);
  state.pendingRecoveryDraft = { key: "draft-key", changes: [
    { rowIndex: 0, columnIndex: 1, value: "first edit" },
    { rowIndex: 1, columnIndex: 1, value: "second edit" },
  ] };
  const restored = context.restoreRecoveryDraft();
  replyCell(posted[0], original);
  await settleReads();
  replyCell(posted[1], "second original");
  await restored;
  runTimers();
  assert.equal(state.editedCells.get("0:1"), original);
  assert.equal(state.editedCells.get("1:1"), "second original");
  assert.equal(JSON.parse(storage.get("draft:draft-key")).changes.length, 2);
});

test("large-file paste reads exact originals before writing and undo restores uncached cells", async () => {
  const { context, state, posted, replyCell } = createLargeDataApp();
  context.LARGE_CELL_CACHE_MAX_BYTES = 1;
  const original = "second original ".repeat(100);
  state.largeData.previewCache.set(1, { row: ["id", original.slice(0, 500)], lengths: [2, original.length] });
  assert.equal(context.pasteClipboardTextIntoSelection("x\ny"), true);
  for (const value of ["1", original]) {
    const request = posted.find((message) => message.kind === "get-cell" && state.largeData.pendingRequests.has(message.token));
    if (request) replyCell(request, value);
    await settleReads();
  }
  assert.equal(state.undoStack.length, 1);
  context.undoLastAction();
  assert.equal(context.getDataCellValue(0, 1), "1");
  assert.equal(context.getDataCellValue(1, 1), original, "undo must restore the exact value, not an empty string or preview");
  assert.equal(state.editedCells.size, 0);
  context.redoLastAction();
  assert.equal(context.getDataCellValue(0, 1), "x");
  assert.equal(context.getDataCellValue(1, 1), "y");
  assert.equal(state.editedCells.get("1:1"), original);
});

test("large-file paste leaves all targets unchanged if reading a later original fails", async () => {
  const { context, state, posted, replyCell } = createLargeDataApp();
  context.pasteClipboardTextIntoSelection("x\ny");
  if (posted[0]) replyCell(posted[0], "1");
  await settleReads();
  assert.equal(state.editedCells.size, 0, "preflight must finish before any write");
  if (posted[1]) replyCell(posted[1], null, "read failed");
  await settleReads();
  assert.equal(state.editedCells.size, 0);
  assert.equal(state.undoStack.length, 0);
  assert.match(context.els.leftStatus.textContent, /粘贴失败/);
});

test("pending paste does not write into a replacement dataset", async () => {
  const { context, state, posted, replyCell } = createLargeDataApp();
  context.pasteClipboardTextIntoSelection("replacement");
  state.loadToken += 1;
  if (posted[0]) replyCell(posted[0], "original");
  await settleReads();
  assert.equal(state.editedCells.size, 0);
  assert.equal(state.undoStack.length, 0);
});

test("a failed restore can retry without losing the saved draft", async () => {
  const { context, state, posted, replyCell, storage, runTimers } = createLargeDataApp();
  const draft = { key: "draft-key", changes: [{ rowIndex: 0, columnIndex: 1, value: "restored" }] };
  state.pendingRecoveryDraft = draft;
  storage.set("draft:draft-key", JSON.stringify(draft));
  const failed = context.restoreRecoveryDraft();
  replyCell(posted[0], null, "read failed");
  await failed;
  assert.equal(state.pendingRecoveryDraft, draft);
  const retried = context.restoreRecoveryDraft();
  replyCell(posted[1], "original");
  await retried;
  runTimers();
  assert.equal(context.getDataCellValue(0, 1), "restored");
  assert.equal(state.editedCells.get("0:1"), "original");
  assert.equal(state.pendingRecoveryDraft, null);
  assert.equal(JSON.parse(storage.get("draft:draft-key")).changes[0].value, "restored");
});

test("pending paste preserves edits made while original values are being read", async () => {
  const { context, state, posted, replyCell } = createLargeDataApp();
  context.pasteClipboardTextIntoSelection("pasted");
  context.setCellValue(0, 1, "newer edit", { previousValue: "original" });
  replyCell(posted[0], "original");
  await settleReads();
  assert.equal(context.getDataCellValue(0, 1), "newer edit");
  assert.equal(state.undoStack.length, 1);
  assert.match(context.els.leftStatus.textContent, /粘贴目标已更改/);
});

test("ordinary-file paste remains synchronous and undoable", () => {
  const { context, state, visibleRows } = createLargeDataApp();
  state.largeData = null;
  state.largeDataWorker = null;
  state.rows = [["a", "1"], ["b", "2"]];
  visibleRows.replace([0, 1], false);
  assert.equal(context.pasteClipboardTextIntoSelection("x\ny"), true);
  assert.equal(state.rows[1][1], "y");
  context.undoLastAction();
  assert.equal(state.rows[0][1], "1");
  assert.equal(state.rows[1][1], "2");
});

test("ordinary derived columns follow chained source edits and resume after undoing a direct override", () => {
  const { context, state } = createLargeDataApp({ realEditRefresh: true });
  state.largeData = null;
  state.largeDataWorker = null;
  state.headers = ["source", "copy", "nested"];
  state.rows = [["old", "old", "old"]];
  state.customColumns = new Map([1, 2].map((index) => [index, {
    type: "add-derived", mode: "copy", sourceColumnIndex: index - 1,
  }]));

  context.setCellValue(0, 0, "source edited");
  context.refreshAfterCellValueBatchChange([{ rowIndex: 0, columnIndex: 0 }]);
  assert.deepEqual(state.rows[0], Array(3).fill("source edited"));
  assert.equal(state.editedCells.size, 1, "recalculation is not a manual edit");

  context.setCellValue(0, 1, "override");
  context.refreshAfterCellValueBatchChange([{ rowIndex: 0, columnIndex: 1 }]);
  assert.deepEqual(state.rows[0], ["source edited", "override", "override"]);
  context.undoLastAction();
  assert.deepEqual(state.rows[0], Array(3).fill("source edited"));
  assert.equal(context.getCellDerivedOverride(0, 1), false);
  context.redoLastAction();
  assert.deepEqual(state.rows[0], ["source edited", "override", "override"]);
});

test("a cancelled unique-value scan releases the column so it can be requested again", () => {
  const { context, state, posted } = createLargeDataApp();
  context.canUseQueryWorker = () => true;

  context.requestColumnUniqueValues(0);
  context.requestColumnUniqueValues(1);
  assert.equal(context.applyColumnScanReply({ type: "unique-values-cancelled", token: 1, columnIndex: 0 }), true);
  assert.equal(state.columnValuePending.has("0"), false);

  context.requestColumnUniqueValues(0);
  assert.deepEqual(posted.map((message) => [message.kind, message.token, message.columnIndex]), [
    ["unique-values", 1, 0],
    ["unique-values", 2, 1],
    ["unique-values", 3, 0],
  ]);

  assert.equal(context.applyColumnScanReply({ type: "unique-values-complete", token: 3, columnIndex: 0, values: [{ value: "x", count: 2 }], truncated: true }), true);
  assert.equal(state.columnValueCache.get("0")[0].count, 2);
  assert.equal(state.columnValueTruncated.has("0"), true);
  assert.equal(context.applyColumnScanReply({ type: "query-complete" }), false);
});
