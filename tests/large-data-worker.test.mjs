import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

function createFile(text, name = "large.csv") {
  const blob = new Blob([text], { type: "text/csv" });
  Object.defineProperties(blob, {
    name: { value: name },
    lastModified: { value: 0 },
  });
  return blob;
}

function createByteFile(bytes, chunkSizes = [bytes.byteLength], name = "large.csv") {
  const sliceRanges = [];
  return {
    name,
    size: bytes.byteLength,
    lastModified: 0,
    sliceRanges,
    slice(start, end) {
      sliceRanges.push([start, end]);
      return new Blob([bytes.slice(start, end)]);
    },
    stream() {
      let offset = 0;
      let chunkIndex = 0;
      return new ReadableStream({
        pull(controller) {
          if (offset >= bytes.length) {
            controller.close();
            return;
          }
          const size = chunkSizes[chunkIndex % chunkSizes.length];
          controller.enqueue(bytes.slice(offset, offset + size));
          offset += size;
          chunkIndex += 1;
        },
      });
    },
  };
}

function createChunkedFile(text, chunkSizes, name = "large.csv") {
  return createByteFile(new TextEncoder().encode(text), chunkSizes, name);
}

function loadLargeWorker() {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const match = html.match(/<script id="large-data-worker-source" type="text\/plain">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html should embed large data worker");
  const messages = [];
  const context = {
    Blob,
    TextDecoder,
    Uint8Array,
    Uint32Array,
    self: { postMessage(message) { messages.push(message); } },
  };
  vm.createContext(context);
  vm.runInContext(match[1], context);
  return { context, messages };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test("large data worker indexes the original File without OPFS and reads rows on demand", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createFile('id,name,notes\n1,Alice,"first row"\n2,Bob,"contains target"\n3,Carol,last'),
    fileKind: "CSV",
    encoding: "auto",
  } });
  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name", "notes"]);
  assert.equal(loaded.result.rowCount, 3);
  assert.equal(loaded.result.indexed, true);
  assert.equal("rows" in loaded.result, false);

  await context.self.onmessage({ data: { kind: "get-previews", token: 0, indices: [0] } });
  const firstPreview = messages.find((message) => message.type === "previews");
  assert.equal(firstPreview.rows[0].row[2], "first row");

  await context.self.onmessage({ data: {
    kind: "query",
    token: 1,
    request: { query: "target", caseSensitive: false, selectedColumn: -1, matchedOnly: true, filters: [], duplicateColumns: [], hiddenRows: [], sort: { column: -1, direction: "none" }, rowWindow: { mode: "all" } },
  } });
  const queried = messages.find((message) => message.type === "query-complete");
  assert.deepEqual([...queried.result.viewIndices], [1]);

  await context.self.onmessage({ data: { kind: "get-rows", token: 2, indices: [1] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [{ rowIndex: 1, row: ["2", "Bob", "contains target"] }]);

  await context.self.onmessage({ data: { kind: "patch-cells", token: 3, changes: [{ rowIndex: 1, columnIndex: 1, value: "Bobby" }] } });
  await context.self.onmessage({ data: { kind: "get-cell", token: 4, rowIndex: 1, columnIndex: 1 } });
  assert.equal(messages.find((message) => message.type === "cell")?.cell.value, "Bobby");
  await context.self.onmessage({ data: { kind: "get-previews", token: 5, indices: [1] } });
  assert.equal(messages.filter((message) => message.type === "previews").at(-1)?.rows[0].row[1], "Bobby");
});

test("indexed and in-memory queries agree on filtering, matching, sorting and window order", async () => {
  const { context, messages } = loadLargeWorker();
  const rows = [
    ["2", "same", "TARGET"], ["10", "same", "target"], ["3", "same", "other"],
    ["4", "same", "target"], ["1", "unique", "target"], ["5", "same", "blocked"],
  ];
  const file = createChunkedFile(["rank,group,note", ...rows.map((row) => row.join(","))].join("\n"), [7, 5, 11]);
  await context.self.onmessage({ data: { kind: "load-large-file", file, fileKind: "CSV", encoding: "auto" } });
  const runInMemory = vm.runInContext("runViewQuery", context);
  const request = {
    query: "target",
    selectedColumn: 2,
    filters: [{ columnIndex: 2, mode: "exclude", values: ["blocked"] }],
    duplicateColumns: [1, 1],
    hiddenRows: [3],
    sort: { column: 0, direction: "desc" },
    rowWindow: { mode: "range", start: 2, end: 3 },
  };
  for (const [offset, matchedOnly] of [false, true].entries()) {
    const effectiveRequest = { ...request, matchedOnly };
    await context.self.onmessage({ data: { kind: "query", token: offset + 1, request: effectiveRequest } });
    const indexed = messages.filter((message) => message.type === "query-complete").at(-1).result;
    const inMemory = runInMemory(effectiveRequest, rows.length, (index) => rows[index], () => new Set(["same"]));
    assert.deepEqual([...indexed.viewIndices], [...inMemory.viewIndices]);
    assert.deepEqual([...indexed.matchedRows], [0, 1]);
    assert.deepEqual([...indexed.viewIndices], matchedOnly ? [0] : [2, 0]);
  }

  const readCount = file.sliceRanges.length;
  await context.self.onmessage({ data: {
    kind: "query", token: 3, request: { hiddenRows: [0, 4], rowWindow: { mode: "first", count: 2 } },
  } });
  const indexed = messages.filter((message) => message.type === "query-complete").at(-1).result;
  assert.deepEqual([...indexed.viewIndices], [1, 2]);
  assert.deepEqual([...indexed.matchedRows], []);
  assert.equal(file.sliceRanges.length, readCount);
});

test("indexed worker distinguishes read errors from query errors for the same token", async () => {
  const { context, messages } = loadLargeWorker();
  const file = createChunkedFile("id,note\n1,target\n2,other", [5]);
  await context.self.onmessage({ data: { kind: "load-large-file", file, fileKind: "CSV", encoding: "auto" } });
  file.slice = () => { throw new Error("source unavailable"); };
  await context.self.onmessage({ data: { kind: "get-cell", token: 1, rowIndex: 0, columnIndex: 1 } });
  await context.self.onmessage({ data: { kind: "query", token: 1, request: { query: "target" } } });
  assert.deepEqual(plain(messages.slice(-2)), [
    { type: "error", token: 1, message: "source unavailable" },
    { type: "query-error", token: 1, message: "source unavailable" },
  ]);
});

test("indexed derived columns share exact values and bounded previews through nested sources", async () => {
  const { context, messages } = loadLargeWorker();
  const text = "source".repeat(200);
  await context.self.onmessage({ data: { kind: "load-large-file", file: createFile(`id,note\n1,${text}`), fileKind: "CSV" } });
  for (const [index, definition] of [
    { type: "add-derived", mode: "copy", sourceColumnIndex: 1 },
    { type: "add-derived", mode: "sequence" },
    { type: "add-derived", mode: "constant", constantValue: "literal" },
    { type: "add-concatenated", items: [{ columnIndex: 3, alias: "Row" }, { columnIndex: 2, alias: "Copy" }] },
  ].entries()) {
    const headers = ["id", "note", "copy", "seq", "constant", "combo"].slice(0, index + 3);
    await context.self.onmessage({ data: {
      kind: "transform-columns", token: index + 1, operation: { ...definition, columnIndex: index + 2, headers },
    } });
  }
  await context.self.onmessage({ data: { kind: "get-rows", token: 5, indices: [0] } });
  const exact = messages.at(-1).rows[0].row;
  const prefix = "# Row\n```markdown\n1\n```\n\n# Copy\n```markdown\n";
  assert.deepEqual([...exact], ["1", text, text, "1", "literal", prefix + text + "\n```"]);
  await context.self.onmessage({ data: { kind: "get-previews", token: 6, indices: [0] } });
  const preview = messages.at(-1).rows[0];
  assert.equal(preview.row[2], exact[2].slice(0, preview.row[2].length));
  assert.equal(preview.row[5], exact[5].slice(0, preview.row[5].length));
  assert.equal(preview.row[5].length, 501);
  assert.equal(preview.lengths[5], preview.row[5].length);

  await context.self.onmessage({ data: {
    kind: "patch-cells", token: 7, changes: [{ rowIndex: 0, columnIndex: 1, value: "edited" }],
  } });
  await context.self.onmessage({ data: { kind: "get-cell", token: 8, rowIndex: 0, columnIndex: 5 } });
  assert.equal(messages.at(-1).cell.value, prefix + "edited\n```");

  await context.self.onmessage({ data: { kind: "transform-columns", token: 9, operation: { type: "delete-column", columnIndex: 2 } } });
  assert.match(messages.at(-1).message, /仍有派生列引用/);
  await context.self.onmessage({ data: { kind: "patch-cells", token: 10, changes: [
    { rowIndex: 0, columnIndex: 2, value: "override" },
    { rowIndex: 0, columnIndex: 1, value: "new source" },
  ] } });
  await context.self.onmessage({ data: { kind: "get-cell", token: 11, rowIndex: 0, columnIndex: 5 } });
  assert.equal(messages.at(-1).cell.value, prefix + "override\n```");
  await context.self.onmessage({ data: { kind: "patch-cells", token: 12, changes: [
    { rowIndex: 0, columnIndex: 2, followSource: true },
  ] } });
  await context.self.onmessage({ data: { kind: "get-cell", token: 13, rowIndex: 0, columnIndex: 5 } });
  assert.equal(messages.at(-1).cell.value, prefix + "new source\n```");
});

test("large data worker uses the tolerant CSV parser across stream chunk boundaries", async () => {
  const { context, messages } = loadLargeWorker();
  const text = [
    "id,name,payload,notes",
    '1,Alice,"{"tags":["a","b"],"ok":true}",```json',
    '{"text":"one, two","items":[1,2]}',
    "```",
    '2,Bob,{"tags":["c","d"],"ok":false},after',
  ].join("\r\n");
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [7, 11, 3, 19]),
    fileKind: "CSV",
    encoding: "auto",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name", "payload", "notes"]);
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.issues.inconsistentRows.length, 0);

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["1", "Alice", '{"tags":["a","b"],"ok":true}', '```json\r\n{"text":"one, two","items":[1,2]}\r\n```'] },
    { rowIndex: 1, row: ["2", "Bob", '{"tags":["c","d"],"ok":false}', "after"] },
  ]);
});

test("large data worker keeps an unclosed bracket from merging later columns", async () => {
  const { context, messages } = loadLargeWorker();
  const text = [
    "name,note,tag",
    "alice,[2024上半年,a",
    "bob,ok,b",
    "carol,fine,c",
  ].join("\n");
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [5, 13, 3]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["name", "note", "tag"]);
  assert.equal(loaded.result.rowCount, 3);

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["alice", "[2024上半年", "a"] },
    { rowIndex: 1, row: ["bob", "ok", "b"] },
    { rowIndex: 2, row: ["carol", "fine", "c"] },
  ]);
});

test("large data worker releases rows after a quoted JSON-looking bracket", async () => {
  const { context, messages } = loadLargeWorker();
  const text = 'name,note,tag\r\nalice,"[2024上半年",a\r\nbob,ok,b';
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 7, 2, 11]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 2);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["alice", "[2024上半年", "a"] },
    { rowIndex: 1, row: ["bob", "ok", "b"] },
  ]);
});

test("large data worker rejects a false structure closed on a later row", async () => {
  const { context, messages } = loadLargeWorker();
  const text = "name,note,tag\nalice,[2024上半年,a\nbob,ok],b\ncarol,fine,c";
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [2, 1, 5, 17]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 3);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["alice", "[2024上半年", "a"] },
    { rowIndex: 1, row: ["bob", "ok]", "b"] },
    { rowIndex: 2, row: ["carol", "fine", "c"] },
  ]);
});

test("large data worker rejects balanced prose and preserves short title rows", async () => {
  for (const expected of [
    {
      text: "id,note,tag\n1,[用户表达,时间周期],z\n2,ok,q",
      headers: ["id", "note", "tag", "Column 4"],
      rows: [
        ["1", "[用户表达", "时间周期]", "z"],
        ["2", "ok", "q", ""],
      ],
    },
    {
      text: "id,note,tag\n1,[开始,a\n用户表达\n时间周期\n],z\n2,ok,q",
      headers: ["id", "note", "tag"],
      rows: [
        ["1", "[开始", "a"],
        ["用户表达", "", ""],
        ["时间周期", "", ""],
        ["]", "z", ""],
        ["2", "ok", "q"],
      ],
    },
    {
      text: "id,note,tag\n1,[2024开始,a\n用户表达\n时间周期",
      headers: ["id", "note", "tag"],
      rows: [
        ["1", "[2024开始", "a"],
        ["用户表达", "", ""],
        ["时间周期", "", ""],
      ],
    },
  ]) {
    const { context, messages } = loadLargeWorker();
    await context.self.onmessage({ data: {
      kind: "load-large-file",
      file: createChunkedFile(expected.text, [1, 4, 2, 9]),
      fileKind: "CSV",
      encoding: "utf-8",
    } });

    const loaded = messages.find((message) => message.type === "loaded");
    assert.deepEqual(plain(loaded.result.headers), expected.headers);
    await context.self.onmessage({
      data: { kind: "get-rows", token: 1, indices: expected.rows.map((_, index) => index) },
    });
    assert.deepEqual(
      plain(messages.find((message) => message.type === "rows").rows),
      expected.rows.map((row, rowIndex) => ({ rowIndex, row })),
    );
  }
});

test("large data worker preserves multiline JSON with ambiguous separators", async () => {
  for (const text of [
    'id,payload,tag\n1,{"text":"a,b"\n,"x":1},z\n2,ok,q',
    'id,payload,tag\n1,{"a":1,   \n"b":2},z\n2,ok,q',
    'id,payload,tag\n1,[1,\n2,3,4\n],z\n2,ok,q',
  ]) {
    const { context, messages } = loadLargeWorker();
    await context.self.onmessage({ data: {
      kind: "load-large-file",
      file: createChunkedFile(text, [3, 1, 9, 2]),
      fileKind: "CSV",
      encoding: "utf-8",
    } });

    const loaded = messages.find((message) => message.type === "loaded");
    assert.equal(loaded.result.rowCount, 2);
    assert.equal(loaded.result.issues.inconsistentRows.length, 0);
    await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
    const rows = messages.find((message) => message.type === "rows").rows;
    assert.equal(rows[0].row[2], "z");
    assert.equal(rows[1].row[1], "ok");
  }
});

test("large data worker ignores dense Markdown pipes absent from the header", async () => {
  const { context, messages } = loadLargeWorker();
  const headers = Array.from({ length: 38 }, (_, index) => `h${index + 1}`);
  const markdownRow = `|${Array.from({ length: 60 }, (_, index) => `c${index + 1}`).join("|")}|`;
  const markdown = Array.from({ length: 8 }, () => markdownRow).join("\r\n");
  const tail = Array.from({ length: 36 }, (_, index) => `v${index + 3}`);
  const text = [
    headers.join(","),
    `1,"${markdown}",${tail.join(",")}`,
    `2,plain,${tail.join(",")}`,
  ].join("\r\n");
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 7, 3, 19]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.file.delimiter, ",");
  assert.deepEqual(plain(loaded.result.headers), headers);
  assert.equal(loaded.result.rowCount, 2);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  const row = messages.find((message) => message.type === "rows").rows[0].row;
  assert.equal(row.length, 38);
  assert.equal(row[1], markdown);
});

test("large data worker replays a rolled back Markdown fence at the right byte offsets", async () => {
  const { context, messages } = loadLargeWorker();
  const text = ["name,note,tag", "alice,```x,a", "bob,ok,b", "carol,fine,c"].join("\n");
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [5, 13, 3]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["alice", "```x", "a"] },
    { rowIndex: 1, row: ["bob", "ok", "b"] },
    { rowIndex: 2, row: ["carol", "fine", "c"] },
  ]);
});

test("large data worker never lets a leading empty record become the header", async () => {
  for (const [label, text] of [
    ["前导空行", "\nid,name,age\n1,张三,20\n2,李四,30\n"],
    ["占位行", ",,\nid,name,age\n1,张三,20\n"],
  ]) {
    const { context, messages } = loadLargeWorker();
    await context.self.onmessage({ data: {
      kind: "load-large-file",
      file: createChunkedFile(text, [3, 11, 7]),
      fileKind: "CSV",
      encoding: "utf-8",
    } });

    const loaded = messages.find((message) => message.type === "loaded");
    assert.deepEqual(plain(loaded.result.headers), ["id", "name", "age"], label);

    await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
    const rows = messages.find((message) => message.type === "rows");
    assert.deepEqual(plain(rows.rows[0].row), ["1", "张三", "20"], label);
  }
});

test("large data worker takes the header from below a title row", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("月度报表\nid;name;age\n1;张三;20\n2;李四;30\n", [7, 3, 15]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name", "age"]);
  assert.equal(loaded.result.rowCount, 3, "标题行仍然算一行数据，不能丢");
  assert.ok(loaded.result.issues.inconsistentRows.some((issue) => issue.type === "表头不在首行"));

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["月度报表", "", ""] },
    { rowIndex: 1, row: ["1", "张三", "20"] },
  ]);
});

test("large data worker honours an explicit header row", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("报表\n说明一\n说明二\n说明三\nid;name;age\n1;a;2\n", [6, 4, 11]),
    fileKind: "CSV",
    delimiter: ";",
    headerRow: 5,
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name", "age"]);
  assert.equal(loaded.result.rowCount, 5, "前言行仍然保留为数据行");
  assert.equal(
    loaded.result.issues.inconsistentRows.some((issue) => issue.type === "表头不在首行"),
    false,
    "用户自己指定的表头行不需要再提示",
  );

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 4] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["报表", "", ""] },
    { rowIndex: 4, row: ["1", "a", "2"] },
  ]);
});

test("large data worker merges unquoted formulas back into one column", async () => {
  const { context, messages } = loadLargeWorker();
  const text = [
    "id,formula,result",
    "1,=IF(A1 > 0, B1, C1),ok",
    "2,=ROUND(SUM(A2, B2), 2),done",
    '3,=CONCAT("a, b", C1),fine',
    "4,plain,last",
  ].join("\n");
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [9, 4, 23]),
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "formula", "result"]);
  assert.equal(loaded.result.issues.inconsistentRows.length, 0, "合并回去之后不该再报列数不一致");

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2, 3] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows), [
    { rowIndex: 0, row: ["1", "=IF(A1 > 0, B1, C1)", "ok"] },
    { rowIndex: 1, row: ["2", "=ROUND(SUM(A2, B2), 2)", "done"] },
    { rowIndex: 2, row: ["3", '=CONCAT("a, b", C1)', "fine"] },
    { rowIndex: 3, row: ["4", "plain", "last"] },
  ]);
});

test("large data worker keeps pretty-printed JSON in one cell", async () => {
  const { context, messages } = loadLargeWorker();
  const pretty = '[\n\t\t\t"BOLL-DMI",\n\t\t\t"MA-WR"\n]';
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(`id,payload,tag\n1,${pretty},x\n2,ok,y\n`, [6, 13, 4]),
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "payload", "tag"]);
  assert.equal(loaded.result.rowCount, 2, "开括号后面的换行是 JSON 缩进，不是记录边界");

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows[0].row), ["1", pretty, "x"]);
});

test("large data worker keeps a quoted JSON blob with bare inner quotes intact", async () => {
  const { context, messages } = loadLargeWorker();
  const payload = '[\\n\\t\\t\\t"BOLL-DMI",\\n\\t\\t\\t"MA-DMI"\\n]';
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(`id,payload,tag\n1,"${payload}",x\n2,ok,y\n`, [5, 11, 3]),
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "payload", "tag"]);
  assert.equal(loaded.result.rowCount, 2);

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.deepEqual(plain(rows.rows[0].row), ["1", payload, "x"]);
});

test("large data worker does not merge records around an invalid quoted structure", async () => {
  const { context, messages } = loadLargeWorker();
  const headers = Array.from({ length: 33 }, (_, index) => `h${index + 1}`);
  const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
  const records = Array.from({ length: 200 }, (_, rowIndex) => {
    const values = Array.from({ length: 33 }, (_, columnIndex) => `r${rowIndex + 1}c${columnIndex + 1}`);
    if (rowIndex === 0) values[12] = '[\n"plain"';
    if (rowIndex === 60) values[12] = "foo]";
    values[12] = quote(values[12]);
    return values.join(",");
  });
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(`${headers.join(",")}\n${records.join("\n")}\n`, [17, 4093, 11]),
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.headers.length, 33);
  assert.equal(loaded.result.rowCount, 200, "后文偶然出现的 ] 不能吞掉前 60 条记录");

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 60, 61] } });
  const rows = messages.find((message) => message.type === "rows");
  assert.equal(rows.rows[0].row[12], '[\n"plain"');
  assert.equal(rows.rows[1].row[12], "foo]");
  assert.equal(rows.rows[2].row[0], "r62c1");
});

test("large data worker points at undoubled quotes when rows break", async () => {
  const { context, messages } = loadLargeWorker();
  const text = 'id,prompt,tag\n1,"```json\n{"model": "gpt", "n": 1}\n```",q\n2,ok,y\n';
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [7, 3, 17]),
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  const hint = loaded.result.issues.inconsistentRows.find((issue) => issue.type === "疑似引号未双写");
  assert.ok(hint, "大文件路径同样要指出是引号没双写");
});

test("large data worker warns when the table collapses into a single column", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    // 前言行超过跳过上限，探测放弃分号；这时不能静默
    file: createChunkedFile("报表\n说明一\n说明二\n说明三\nid;name;age\n1;a;2\n", [5, 9]),
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.headers.length, 1);
  const warning = loaded.result.issues.inconsistentRows.find((issue) => issue.type === "分隔符可能判断有误");
  assert.ok(warning, "大文件路径同样不能静默");
  assert.match(warning.detail, /分号/);
});

test("large data worker honours an explicitly supplied delimiter", async () => {
  const { context, messages } = loadLargeWorker();
  // .tsv 由扩展名定分隔符：这个文件带标题行，靠探测会被判成逗号
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("导出说明\nid\tname\tage\n1\ta\t2\n", [4, 13]),
    fileKind: "CSV",
    delimiter: "\t",
    encoding: "utf-8",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.file.delimiter, "\t");
  assert.equal(loaded.result.headers.length, 3);
});

test("large data worker returns bounded previews and an exact full cell", async () => {
  const { context, messages } = loadLargeWorker();
  const fullValue = `prefix,"quoted"\n${"x".repeat(900)}`;
  const csvValue = fullValue.replaceAll('"', '""');
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(`id,text\r\n1,"${csvValue}"`, [1, 2, 5, 13]),
    fileKind: "CSV",
    encoding: "auto",
  } });

  await context.self.onmessage({ data: { kind: "get-previews", token: 1, indices: [0] } });
  const preview = messages.find((message) => message.type === "previews").rows[0];
  // 比 CELL_PREVIEW_LIMIT 多一个字符，主线程 summarize() 才能识别出这个 cell 被截断了
  assert.equal(preview.row[1].length, 501);
  assert.equal(preview.row[1], fullValue.slice(0, 501));

  await context.self.onmessage({ data: { kind: "get-cell", token: 2, rowIndex: 0, columnIndex: 1 } });
  const cell = messages.find((message) => message.type === "cell").cell;
  assert.equal(cell.value, fullValue);
});

test("large data worker reads huge-row cell previews with bounded concurrency", async () => {
  const { context, messages } = loadLargeWorker();
  const columnCount = 20;
  const headers = Array.from({ length: columnCount }, (_, index) => `c${index + 1}`);
  const values = Array.from({ length: columnCount }, (_, index) => String(index).repeat(6000));
  const file = createChunkedFile(`${headers.join(",")}\n${values.join(",")}`, [8192]);
  const originalSlice = file.slice.bind(file);
  let trackPreviewReads = false;
  let activeReads = 0;
  let maxActiveReads = 0;
  file.slice = (start, end) => {
    const blob = originalSlice(start, end);
    if (!trackPreviewReads) return blob;
    return {
      async arrayBuffer() {
        activeReads += 1;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return await blob.arrayBuffer();
        } finally {
          activeReads -= 1;
        }
      },
    };
  };

  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file,
    fileKind: "CSV",
    delimiter: ",",
    encoding: "utf-8",
  } });
  trackPreviewReads = true;
  await context.self.onmessage({ data: { kind: "get-previews", token: 1, indices: [0] } });

  const preview = messages.find((message) => message.type === "previews").rows[0];
  assert.equal(preview.row.length, columnCount);
  assert.equal(preview.row[1], values[1].slice(0, 501));
  assert.ok(maxActiveReads > 1, `expected concurrent preview reads, got ${maxActiveReads}`);
  assert.ok(maxActiveReads <= 16, `preview concurrency exceeded its bound: ${maxActiveReads}`);
});

test("large data worker reads only the requested CSV cell byte range", async () => {
  const { context, messages } = loadLargeWorker();
  const left = "a".repeat(1000);
  const right = "b".repeat(1200);
  const file = createChunkedFile(`id,left,right\n1,${left},${right}`, [17, 31]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file,
    fileKind: "CSV",
    encoding: "auto",
  } });
  file.sliceRanges.length = 0;

  await context.self.onmessage({ data: { kind: "get-cell", token: 1, rowIndex: 0, columnIndex: 2 } });
  assert.equal(messages.find((message) => message.type === "cell").cell.value, right);
  assert.deepEqual(file.sliceRanges, [[file.size - right.length, file.size]]);
});

test("large data worker decodes indexed GB18030 cells from exact byte ranges", async () => {
  const { context, messages } = loadLargeWorker();
  const ascii = new TextEncoder();
  const bytes = new Uint8Array([
    ...ascii.encode("id,"), 0xb1, 0xb8, 0xd7, 0xa2, ...ascii.encode("\r\n1,"), 0xd6, 0xd0, 0xce, 0xc4,
  ]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createByteFile(bytes, [4, 1, 3]),
    fileKind: "CSV",
    encoding: "gb18030",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "备注"]);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows[0].row), ["1", "中文"]);
});

test("large data worker keeps UTF-8 when the sample boundary splits a character", async () => {
  const { context, messages } = loadLargeWorker();
  // 采样上限是 512 KiB，构造一个让边界正好落在三字节汉字中间的文件
  const head = new TextEncoder().encode("id,txt\n1,");
  const body = new TextEncoder().encode(`${"中".repeat(400000)}\n`);
  const bytes = new Uint8Array(head.length + body.length);
  bytes.set(head, 0);
  bytes.set(body, head.length);
  assert.equal((bytes[512 * 1024 - 1] & 0xc0) === 0x80, true, "boundary should land inside a character");

  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createByteFile(bytes, [1 << 16]),
    fileKind: "CSV",
    encoding: "auto",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.file.encoding, "UTF-8");
  assert.deepEqual(plain(loaded.result.headers), ["id", "txt"]);
});

test("large data worker treats GB18030 trailing bytes as text, not as escapes", async () => {
  const { context, messages } = loadLargeWorker();
  const ascii = new TextEncoder();
  // 0x81 0x5C 是一个合法 GBK 汉字，次字节正好是 ASCII 的反斜杠
  const bytes = new Uint8Array([
    ...ascii.encode("id,name,tail\n1,"),
    0x81, 0x5c,
    ...ascii.encode(",x\n2,ok,y\n"),
  ]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createByteFile(bytes, [bytes.length]),
    fileKind: "CSV",
    encoding: "gb18030",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.issues.inconsistentRows.length, 0);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  const row = plain(messages.find((message) => message.type === "rows").rows[0].row);
  assert.equal(row.length, 3, "the trailing byte must not swallow the delimiter");
  assert.equal(row[2], "x");
});

test("large data worker does not let a stray bracket collapse the whole file", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("name,note\nalice,[TODO\nbob,ok\ncarol,fine\n", [6, 13, 4]),
    fileKind: "CSV",
    encoding: "auto",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 3);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["alice", "[TODO"] },
    { rowIndex: 1, row: ["bob", "ok"] },
    { rowIndex: 2, row: ["carol", "fine"] },
  ]);
});

test("large data worker keeps a backslash-terminated cell in its own column", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("path,next\nC:\\data\\,2024\nb,3\n", [5, 9, 3]),
    fileKind: "CSV",
    encoding: "auto",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.issues.inconsistentRows.length, 0);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows[0].row), ["C:\\data\\", "2024"]);
});

// 严格优先的核心保证：合法 CSV 里不存在列数对不上的记录，宽容重读一次都不该发生。
// 严格扫描完全是流式的，除了开头的采样和表头 cell 解码，不该再回头 slice 任何字节——
// 这条既是正确性（宽容逻辑碰不到合法文件），也是大文件路径的性能底线。
test("large data worker never re-reads bytes for a well-formed CSV", async () => {
  const { context, messages } = loadLargeWorker();
  const rows = Array.from(
    { length: 200 },
    (_, index) => `${index},"note ${index}, with comma","C:\\dir\\"`,
  );
  const text = `id,note,path\n${rows.join("\n")}\n`;
  const file = createChunkedFile(text, [64]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file,
    fileKind: "CSV",
    encoding: "utf-8",
  } });

  const loadReads = file.sliceRanges.slice();
  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 200);
  assert.equal(loaded.result.issues.inconsistentRows.length, 0);

  // loadReads[0] 是开头 512 KiB 的编码/分隔符采样，其余只能落在表头行之内
  const headerEnd = text.indexOf("\n");
  assert.deepEqual(
    loadReads.slice(1).filter(([, end]) => end > headerEnd),
    [],
    "合法 CSV 不该触发任何宽容重读",
  );

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [7] } });
  assert.deepEqual(
    plain(messages.find((message) => message.type === "rows").rows[0].row),
    ["7", "note 7, with comma", "C:\\dir\\"],
  );
});

test("large data worker handles JSONL CRLF split across stream chunks", async () => {
  const { context, messages } = loadLargeWorker();
  const text = '{"id":1,"text":"first"}\r\n{"id":2,"text":"second"}\r\n';
  const firstCr = text.indexOf("\r") + 1;
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [firstCr, 1, 7], "large.jsonl"),
    fileKind: "JSONL",
    encoding: "auto",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 2);
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1", "first"] },
    { rowIndex: 1, row: ["2", "second"] },
  ]);
});

test("large data worker indexes a pretty JSON object array across byte boundaries", async () => {
  const { context, messages } = loadLargeWorker();
  const text = `\uFEFF[
    {"10":"ten","2":"two","na\\u006de":"Alice","payload":{"tags":["a","]}"]}},
    {"2":"deux","name":"Bob","extra":true}
  ]`;
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 2, 3, 7], "pretty.json"),
    fileKind: "JSON",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["2", "10", "name", "payload", "extra"]);
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.file.kind, "JSON");
  assert.equal(loaded.result.file.delimiter, "$");

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["two", "ten", "Alice", '{"tags":["a","]}"]}', ""] },
    { rowIndex: 1, row: ["deux", "", "Bob", "", "true"] },
  ]);
});

test("large data worker finds the unique nested object array in a JSON wrapper", async () => {
  const { context, messages } = loadLargeWorker();
  const text = JSON.stringify({
    total: 2,
    tags: ["metadata", "not rows"],
    empty: [],
    response: { data: [{ id: 1, note: "a } ] , b" }, { id: 2, note: "ok" }] },
  }, null, 2);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [5, 1, 11, 2], "wrapped.json"),
    fileKind: "JSON",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "note"]);
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.file.delimiter, "$.response.data");
});

test("large data worker rejects ambiguous or malformed JSON arrays", async () => {
  const ambiguous = loadLargeWorker();
  await ambiguous.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('{"left":[{"id":1}],"right":[{"id":2}]}', [3, 1, 5], "ambiguous.json"),
    fileKind: "JSON",
  } });
  assert.match(ambiguous.messages.find((message) => message.type === "error").message, /多个记录数组/);

  const malformedInputs = [
    '[{"id":1},]',
    '[{"id":tru}]',
    '[{"id" 1}]',
    '[{"id":"\\x"}]',
    '[{"id":1}',
  ];
  // 注意 `[{"id":1},"not an object"]` 不在此列：语法本身是合法的，非对象元素
  // 现在跳过并计入 issues，见「skips non-object JSON elements」。
  for (const [index, input] of malformedInputs.entries()) {
    const malformed = loadLargeWorker();
    await malformed.context.self.onmessage({ data: {
      kind: "load-large-file",
      file: createChunkedFile(input, [1, 2, 3], `malformed-${index}.json`),
      fileKind: "JSON",
    } });
    assert.ok(malformed.messages.find((message) => message.type === "error"), input);
  }
});

test("large data worker keeps a 400k JSON cell lazy and exact", async () => {
  const { context, messages } = loadLargeWorker();
  const longText = `开${"x".repeat(400000)}终`;
  const text = JSON.stringify([{ id: 1, content: longText }]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [65536, 7, 4093], "long-cell.json"),
    fileKind: "JSON",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 1);
  await context.self.onmessage({ data: { kind: "get-previews", token: 1, indices: [0] } });
  const preview = messages.find((message) => message.type === "previews").rows[0];
  assert.equal(preview.row[1].length, 501);

  await context.self.onmessage({ data: { kind: "get-cell", token: 2, rowIndex: 0, columnIndex: 1 } });
  assert.equal(messages.find((message) => message.type === "cell").cell.value, longText);
});

test("large data worker skips non-object JSON elements instead of failing the file", async () => {
  const { context, messages } = loadLargeWorker();
  const text = JSON.stringify([
    { id: 1, name: "Alice" },
    null,
    { id: 2, name: "Bob" },
    "junk",
    [1, 2],
    { id: 3, name: "Carol" },
  ]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 2, 3, 7], "holes.json"),
    fileKind: "JSON",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 3, "object elements should still load");
  assert.equal(loaded.result.file.skippedElements, 3);
  assert.deepEqual(plain(loaded.result.headers), ["id", "name"]);

  const skipIssues = loaded.result.issues.inconsistentRows.filter((issue) => issue.type === "非对象元素已跳过");
  assert.deepEqual(plain(skipIssues.map((issue) => issue.detail)), [
    "源数组第 2 项是null，不能作为一行",
    "源数组第 4 项是非对象值，不能作为一行",
    "源数组第 5 项是数组，不能作为一行",
  ]);
  // 跳过的元素没有对应表格行，行号必须留空而不是指向别人的行
  assert.deepEqual(plain(skipIssues.map((issue) => issue.rowNumber)), [-1, -1, -1]);

  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1", "Alice"] },
    { rowIndex: 1, row: ["2", "Bob"] },
    { rowIndex: 2, row: ["3", "Carol"] },
  ]);
});

test("large data worker still rejects arrays whose elements can never be rows", async () => {
  for (const text of ['["a","b"]', "[null,null]", "[1,2,3]"]) {
    const { context, messages } = loadLargeWorker();
    await context.self.onmessage({ data: {
      kind: "load-large-file",
      file: createChunkedFile(text, [3, 1, 5], "no-records.json"),
      fileKind: "JSON",
    } });
    assert.match(
      messages.find((message) => message.type === "error").message,
      /仅支持 JSON 对象数组、数组的数组，或顶层单个对象/,
      `${text} 不该被当成记录数组`,
    );
  }
});

test("large data worker prefers the clean object array when another one has holes", async () => {
  const { context, messages } = loadLargeWorker();
  const text = JSON.stringify({ mixed: [{ a: 1 }, "junk"], data: [{ id: 1 }, { id: 2 }] });
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [4, 1, 9], "prefer-clean.json"),
    fileKind: "JSON",
  } });

  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.file.delimiter, "$.data");
  assert.equal(loaded.result.rowCount, 2);
  assert.equal(loaded.result.file.skippedElements, 0);
});

test("large data worker accepts JSON numbers longer than the primitive guard used to allow", async () => {
  const { context, messages } = loadLargeWorker();
  const bigInteger = "1".repeat(70);
  const precise = `0.${"1".repeat(80)}`;
  const text = `[{"id":${bigInteger},"ratio":${precise}}]`;
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 2, 3, 7], "long-numbers.json"),
    fileKind: "JSON",
  } });

  assert.equal(messages.find((message) => message.type === "error"), undefined, "long numeric literals are valid JSON");
  assert.equal(messages.find((message) => message.type === "loaded").result.rowCount, 1);

  // 上限仍在，只是抬高到真实数据到不了的地方
  const overflow = loadLargeWorker();
  await overflow.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(`[{"id":${"1".repeat(600)}}]`, [64], "overflow.json"),
    fileKind: "JSON",
  } });
  assert.match(overflow.messages.find((message) => message.type === "error").message, /超过 512 字节/);
});

test("large data worker explains that JSON must be UTF-8 instead of leaking the decoder error", async () => {
  const { context, messages } = loadLargeWorker();
  // [{"a":"中文"}] 用 GB18030 编码：0xd6d0 0xcec4
  const bytes = new Uint8Array([
    0x5b, 0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xd6, 0xd0, 0xce, 0xc4, 0x22, 0x7d, 0x5d,
  ]);
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createByteFile(bytes, [3, 1, 5], "gb18030.json"),
    fileKind: "JSON",
  } });

  const error = messages.find((message) => message.type === "error");
  assert.match(error.message, /JSON 仅支持 UTF-8 编码/);
  assert.doesNotMatch(error.message, /第 1 项/, "编码问题是整份文件的问题，不该报成某一条记录");
  assert.doesNotMatch(error.message, /encoding utf-8/, "不该泄漏 TextDecoder 的英文原文");
});

test("large data worker reads an array of arrays, taking a leading string row as headers", async () => {
  const withHeader = loadLargeWorker();
  await withHeader.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('[["id","name"],[1,"Alice"],[2,"Bob"]]', [1, 2, 3, 7], "rows.json"),
    fileKind: "JSON",
  } });
  const loaded = withHeader.messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name"]);
  assert.equal(loaded.result.rowCount, 2, "表头行不能再作为数据行出现");
  await withHeader.context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  assert.deepEqual(plain(withHeader.messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1", "Alice"] },
    { rowIndex: 1, row: ["2", "Bob"] },
  ]);

  // 首行不全是字符串就不当表头，改用位置列名，一行数据都不丢
  const noHeader = loadLargeWorker();
  await noHeader.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile("[[1,2],[3,4,5]]", [2, 1, 9], "matrix.json"),
    fileKind: "JSON",
  } });
  const matrix = noHeader.messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(matrix.result.headers), ["Column 1", "Column 2", "Column 3"], "列宽取各行最大值");
  assert.equal(matrix.result.rowCount, 2);
  await noHeader.context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1] } });
  assert.deepEqual(plain(noHeader.messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1", "2", ""] },
    { rowIndex: 1, row: ["3", "4", "5"] },
  ]);
});

test("large data worker falls back to the root object as a single row", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('{"id":1,"name":"张三","tags":["a","b"]}', [1, 3, 7], "single.json"),
    fileKind: "JSON",
  } });
  const loaded = messages.find((message) => message.type === "loaded");
  assert.deepEqual(plain(loaded.result.headers), ["id", "name", "tags"]);
  assert.equal(loaded.result.rowCount, 1);
  assert.equal(loaded.result.file.delimiter, "$");
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1", "张三", '["a","b"]'] },
  ]);
});

test("large data worker honours a manual records path and merges repeats of it", async () => {
  const { context, messages } = loadLargeWorker();
  const text = JSON.stringify({
    pages: [
      { page: 1, rows: [{ id: 1 }, { id: 2 }] },
      { page: 2, rows: [{ id: 3 }] },
    ],
  });
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [1, 2, 3, 7], "paged.json"),
    fileKind: "JSON",
    recordsPath: "$.pages[].rows",
  } });
  const loaded = messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.file.delimiter, "$.pages[].rows");
  assert.equal(loaded.result.rowCount, 3, "同一路径下的多个数组按文件顺序合并");
  await context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0, 1, 2] } });
  assert.deepEqual(plain(messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["1"] },
    { rowIndex: 1, row: ["2"] },
    { rowIndex: 2, row: ["3"] },
  ]);

  // 不给路径时选中的是外层 pages，这正是需要手工覆盖的场景
  const auto = loadLargeWorker();
  await auto.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile(text, [5], "paged.json"),
    fileKind: "JSON",
  } });
  assert.equal(auto.messages.find((message) => message.type === "loaded").result.file.delimiter, "$.pages");
});

test("large data worker lists the available paths when the manual one matches nothing", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('{"data":[{"id":1}],"meta":{"tags":["x"]}}', [4, 1, 11], "wrong-path.json"),
    fileKind: "JSON",
    recordsPath: "$.records",
  } });
  const error = messages.find((message) => message.type === "error");
  assert.match(error.message, /记录路径 \$\.records 没有匹配到任何数组/);
  assert.match(error.message, /\$\.data/, "要把可选路径列出来，否则使用者只能猜");
  assert.match(error.message, /\$\.meta\.tags/);
});

test("large data worker points at an ambiguous file's records path control", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('{"left":[{"id":1}],"right":[{"id":2}]}', [3, 1, 5], "ambiguous.json"),
    fileKind: "JSON",
  } });
  const error = messages.find((message) => message.type === "error");
  assert.match(error.message, /检测到多个记录数组（\$\.left、\$\.right）/);
  assert.match(error.message, /记录路径/, "报错要告诉使用者去哪儿指定");

  // 指定之后就能读出来
  const picked = loadLargeWorker();
  await picked.context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createChunkedFile('{"left":[{"id":1}],"right":[{"id":2}]}', [3, 1, 5], "ambiguous.json"),
    fileKind: "JSON",
    recordsPath: "$.right",
  } });
  const loaded = picked.messages.find((message) => message.type === "loaded");
  assert.equal(loaded.result.rowCount, 1);
  await picked.context.self.onmessage({ data: { kind: "get-rows", token: 1, indices: [0] } });
  assert.deepEqual(plain(picked.messages.find((message) => message.type === "rows").rows), [
    { rowIndex: 0, row: ["2"] },
  ]);
});

test("large data worker warns about a huge projected cell count but still loads", async () => {
  // 决定索引内存的是 cell 数而不是字节数，所以用同样"大"的两份文件对照：
  // 窄表列多 → cell 多 → 警告；宽表列少但单元格长 → cell 少 → 一声不吭。
  const narrowRow = `${Array.from({ length: 40 }, (_, i) => `v${i}`).join(",")}\n`;
  const wideRow = `${"x".repeat(4000)},${"y".repeat(4000)}\n`;
  const build = (row, header, bytes) => {
    const body = row.repeat(Math.ceil((bytes - header.length) / row.length));
    return createChunkedFile(header + body, [1 << 16], "big.csv");
  };

  const narrow = loadLargeWorker();
  const narrowFile = build(narrowRow, `${Array.from({ length: 40 }, (_, i) => `c${i}`).join(",")}\n`, 1 << 20);
  // 采样只看得到前 512 KiB，projected 按整份文件外推，这里把 size 撑到 3 GiB
  Object.defineProperty(narrowFile, "size", { value: 3 * 1024 * 1024 * 1024 });
  await narrow.context.self.onmessage({ data: {
    kind: "load-large-file", file: narrowFile, fileKind: "CSV", encoding: "utf-8",
  } });
  const warning = narrow.messages.find((message) => message.type === "index-warning");
  assert.ok(warning, "超大 cell 数要给出警告");
  assert.match(warning.message, /亿个单元格/);
  assert.match(warning.message, /GB 内存/, "要给出估算出来的内存，不能只说超限");
  assert.match(warning.message, /不是文件体积/, "要说清楚拆分的依据是行数而非体积");
  assert.equal(narrow.messages.find((message) => message.type === "error"), undefined, "只警告，不拒绝");
  assert.ok(narrow.messages.find((message) => message.type === "loaded"), "警告之后照常载入");

  // 警告必须赶在扫描前发出：等扫完再说，该崩的早就崩了
  const firstProgress = narrow.messages.findIndex((message) => message.type === "progress");
  assert.ok(
    firstProgress === -1 || narrow.messages.indexOf(warning) < firstProgress,
    "警告要早于第一条扫描进度",
  );

  const wide = loadLargeWorker();
  const wideFile = build(wideRow, "left,right\n", 1 << 20);
  Object.defineProperty(wideFile, "size", { value: 3 * 1024 * 1024 * 1024 });
  await wide.context.self.onmessage({ data: {
    kind: "load-large-file", file: wideFile, fileKind: "CSV", encoding: "utf-8",
  } });
  assert.equal(
    wide.messages.find((message) => message.type === "index-warning"),
    undefined,
    "同样 3 GiB，但单元格少，不该被字节数连坐",
  );
});

test("small CSV files never trigger the cell projection warning", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createFile("id,name\n1,Alice\n2,Bob"),
    fileKind: "CSV",
    encoding: "auto",
  } });
  assert.equal(messages.find((message) => message.type === "error"), undefined);
  assert.equal(messages.find((message) => message.type === "loaded").result.rowCount, 2);
});

const DUPLICATE_QUERY = { query: "", caseSensitive: false, selectedColumn: -1, matchedOnly: false, filters: [], duplicateColumns: [0], hiddenRows: [], sort: { column: -1, direction: "none" }, rowWindow: { mode: "all" } };

test("large data worker does not cache duplicate values from a cancelled scan", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createFile("key,note\nrepeat,a\nunique,b\nrepeat,c"),
    fileKind: "CSV",
    encoding: "auto",
  } });
  // 第二条查询在第一条开始扫描之前就到了，第一条的重复值扫描一启动就被判为过期。
  const cancelled = context.self.onmessage({ data: { kind: "query", token: 1, request: DUPLICATE_QUERY } });
  const current = context.self.onmessage({ data: { kind: "query", token: 2, request: DUPLICATE_QUERY } });
  await Promise.all([cancelled, current]);

  const completed = messages.filter((message) => message.type === "query-complete");
  assert.deepEqual(completed.map((message) => message.token), [2]);
  assert.deepEqual([...completed[0].result.viewIndices], [0, 2]);
});

test("large data worker answers every column scan, including cancelled ones", async () => {
  const { context, messages } = loadLargeWorker();
  await context.self.onmessage({ data: {
    kind: "load-large-file",
    file: createFile("a,b\n1,x\n2,y"),
    fileKind: "CSV",
    encoding: "auto",
  } });
  const first = context.self.onmessage({ data: { kind: "unique-values", token: 1, columnIndex: 0 } });
  const profile = context.self.onmessage({ data: { kind: "column-profile", token: 1, columnIndex: 0 } });
  const second = context.self.onmessage({ data: { kind: "unique-values", token: 2, columnIndex: 1 } });
  await Promise.all([first, profile, second]);

  const replies = messages
    .filter((message) => /^(unique-values|column-profile)-/.test(message.type))
    .map((message) => [message.type, message.token, message.columnIndex]);
  assert.deepEqual(replies, [
    ["unique-values-cancelled", 1, 0],
    // 列画像和唯一值统计各自判活，token 相同也互不取消。
    ["column-profile-complete", 1, 0],
    ["unique-values-complete", 2, 1],
  ]);
});
