import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import vm from "node:vm";

const revision = process.argv[2];
const html = revision
  ? execFileSync("git", ["show", `${revision}:index.html`], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })
  : readFileSync(new URL("../index.html", import.meta.url), "utf8");
const source = html.match(/<script id="large-data-worker-source" type="text\/plain">([\s\S]*?)<\/script>/)?.[1];
assert.ok(source, "Missing indexed worker in index.html");

const blockRows = 1024;
const blocks = 256;
const block = Array.from({ length: blockRows }, (_, index) => {
  const sku = index % 16 === 0 ? "target" : "normal";
  const text = "local record payload ".repeat(6);
  return `${index},${sku},${index % 5},${text}\n`;
}).join("");
const file = new File(["id,sku,group,note\n", ...Array(blocks).fill(block)], "indexed-benchmark.csv");
const rowCount = blockRows * blocks;
assert.ok(file.size > 24 * 1024 * 1024, "Benchmark must exceed the indexed CSV threshold");

let reply;
const context = vm.createContext({
  Blob, TextDecoder, Uint8Array, Uint32Array,
  self: { postMessage(message) {
    if (["loaded", "query-complete", "previews", "error", "query-error"].includes(message.type)) reply = message;
  } },
});
vm.runInContext(source, context);

async function measure(data, replyType) {
  reply = undefined;
  const start = performance.now();
  await context.self.onmessage({ data });
  const elapsed = performance.now() - start;
  assert.equal(reply?.type, replyType, reply?.message);
  return Number(elapsed.toFixed(1));
}

const indexMs = await measure({ kind: "load-large-file", file, fileKind: "CSV", encoding: "auto" }, "loaded");
assert.equal(reply.result.rowCount, rowCount);
const queryMs = await measure({
  kind: "query",
  token: 1,
  request: { query: "target", selectedColumn: 1, matchedOnly: true },
}, "query-complete");
assert.equal(reply.result.viewIndices.length, rowCount / 16);
const previewMs = await measure({
  kind: "get-previews", token: 2, indices: [0, 1, 2, 3, rowCount / 2, rowCount / 2 + 1, rowCount - 2, rowCount - 1],
}, "previews");
assert.equal(reply.rows.length, 8);

console.log(JSON.stringify({
  revision: revision || "working copy",
  node: process.version,
  rows: rowCount,
  sizeMiB: Number((file.size / (1024 * 1024)).toFixed(2)),
  indexMs,
  queryMs,
  previewMs,
  peakRssMiB: Number((process.resourceUsage().maxRSS / 1024).toFixed(1)),
}));
