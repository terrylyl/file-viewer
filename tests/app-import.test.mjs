import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const appSource = ["shared/issues", "app/state", "app/dataset", "app/import"].map((name) =>
  readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8"),
).join("\n\n");
const settle = () => new Promise((resolve) => setImmediate(resolve));

function createImportApp() {
  const workers = [];
  const datasets = [];
  const progress = [];
  const title = {};
  const detail = {};
  function createWorker(type) {
    const worker = {
      type,
      posts: [],
      terminate() { this.terminated = true; },
      postMessage(message, transfer) { this.posts.push({ message, transfer }); },
      reply(data) { this.onmessage({ data }); },
    };
    workers.push(worker);
    return worker;
  }
  const context = vm.createContext({
    document: { getElementById: () => ({ style: {}, querySelector: (tag) => tag === "strong" ? title : detail }) },
    window: { setInterval: () => 1, clearInterval() {} },
    terminateQueryWorker() {},
    endLargeDataSession() {},
    resetXlsxConversionOffer() {},
    setProgress: (...args) => progress.push(args),
    confirmDatasetReplacement: () => true,
    closeClipboardImportPopover() {},
  });
  vm.runInContext(appSource, context);
  context.createCsvWorker = () => createWorker("buffer");
  context.createLargeDataWorker = () => createWorker("indexed");
  context.resetExcelWorkbook = () => {};
  context.setDataset = (result) => datasets.push(result);
  return { context, workers, datasets, progress, title, detail, ...vm.runInContext("({ els, state })", context) };
}

test("TSV imports use the same overrides in buffered and indexed reads", async () => {
  for (const [size, mode] of [[100, "buffer"], [24 * 1024 * 1024, "indexed"]]) {
    const { context, els, workers } = createImportApp();
    const file = { name: "input.TSV", size, lastModified: 123, arrayBuffer: async () => new ArrayBuffer(1) };
    context.handleFiles([file]);
    await settle();
    assert.equal(workers[0].type, mode);
    assert.equal(workers[0].posts[0].message.delimiter, "\t");
    if (mode === "buffer") assert.equal(workers[0].posts[0].transfer[0], workers[0].posts[0].message.buffer);
    else assert.equal(workers[0].posts[0].message.file, file);

    els.delimiterSelect.value = ";";
    els.headerRowInput.value = "2";
    els.strictCsvInput.checked = true;
    context.reimportWithOverrides();
    await settle();
    const request = workers[1].posts[0].message;
    assert.equal(request.delimiter, ";");
    assert.equal(request.headerRow, 2);
    assert.equal(request.strict, true);
    assert.equal(workers[0].terminated, true);
  }
});

test("JSON always uses indexing, while a small JSONL opens through the buffer worker", async () => {
  const { context, els, workers, datasets, state } = createImportApp();
  context.handleFiles([{ name: "input.JSON", size: 10 }]);
  assert.equal(workers[0].type, "indexed");
  assert.equal(workers[0].posts[0].message.fileKind, "JSON");
  assert.equal(els.jsonRecordsPathLabel.hidden, false);

  context.handleFiles([{ name: "input.jsonl", size: 10, lastModified: 123, arrayBuffer: async () => new ArrayBuffer(1) }]);
  await settle();
  const worker = workers[1];
  assert.equal(worker.posts[0].message.kind, "parse-jsonl");
  assert.equal(worker.posts[0].message.fileLastModified, 123);
  assert.equal(els.jsonRecordsPathLabel.hidden, true);
  const result = { headers: ["id"], rows: [["1"]] };
  worker.reply({ type: "complete", result });
  assert.deepEqual(datasets, [result]);
  assert.equal(worker.terminated, true);
  assert.equal(state.loadingWorker, null);
});

test("ordinary CSV leaves delimiter detection to the worker", async () => {
  const { context, workers } = createImportApp();
  context.handleFiles([{ name: "input.csv", size: 10, arrayBuffer: async () => new ArrayBuffer(1) }]);
  await settle();
  assert.equal(workers[0].posts[0].message.kind, "parse-csv");
  assert.equal(workers[0].posts[0].message.delimiter, "");
});

test("a replaced buffered import can no longer report results or overwrite progress", async () => {
  const { context, workers, datasets, progress } = createImportApp();
  let release;
  context.handleFiles([{ name: "waiting.csv", size: 10, arrayBuffer: () => new Promise((resolve) => { release = resolve; }) }]);
  const nextFile = { name: "next.csv", size: 10, arrayBuffer: async () => new ArrayBuffer(1) };
  context.handleFiles([nextFile]);
  await settle();
  release(new ArrayBuffer(1));
  await settle();
  assert.equal(workers.length, 1, "a stale read cannot create a worker");
  context.handleFiles([nextFile]);
  await settle();
  const count = progress.length;
  workers[0].reply({ type: "progress", progress: 0.9 });
  workers[0].reply({ type: "complete", result: { headers: ["stale"] } });
  assert.equal(progress.length, count);
  assert.deepEqual(datasets, []);
});

test("buffered imports surface read and worker failures using the active format label", async () => {
  const { context, title, detail, workers, state } = createImportApp();
  context.handleFiles([{ name: "input.csv", size: 10, arrayBuffer: async () => { throw new Error("read failed"); } }]);
  await settle();
  assert.equal(title.textContent, "解析失败");
  assert.equal(detail.textContent, "read failed");

  context.handleFiles([{ name: "input.jsonl", size: 10, arrayBuffer: async () => new ArrayBuffer(1) }]);
  await settle();
  let prevented = false;
  workers[0].onerror({ message: "worker stopped", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(title.textContent, "JSONL 解析失败");
  assert.equal(detail.textContent, "worker stopped");
  assert.equal(workers[0].terminated, true);
  assert.equal(state.loadingWorker, null);

  context.createCsvWorker = () => { throw new Error("worker cannot start"); };
  context.handleFiles([{ name: "input.csv", size: 10, arrayBuffer: async () => new ArrayBuffer(1) }]);
  await settle();
  assert.equal(title.textContent, "解析失败");
  assert.equal(detail.textContent, "worker cannot start");
  assert.equal(state.loadingWorker, null);
});
