import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

function loadSharedCore(...paths) {
  const context = {};
  vm.createContext(context);
  for (const path of paths) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    vm.runInContext(source, context);
  }
  return context;
}

test("dataset issues own independent lists and bound row samples", () => {
  const core = loadSharedCore("../src/shared/issues.js");
  const issues = core.createDatasetIssues();
  const sample = core.createDatasetIssue("test", 2, 0, "id", "detail", "x".repeat(350));
  issues.longFields.push(sample);
  assert.equal(sample.sample, "x".repeat(300));
  assert.equal(core.createDatasetIssues().longFields.length, 0);
  assert.equal(core.isSparseRow(3, 5), true);
  assert.equal(core.isSparseRow(2, 5), false);
  assert.equal(core.isSparseRow(1, 1), false);
});

test("in-memory queries skip hidden rows before calling the row reader", () => {
  const { runViewQuery } = loadSharedCore("../src/shared/filters.js");
  const reads = [];
  const result = runViewQuery({ hiddenRows: [0, 2] }, 3, (index) => {
    reads.push(index);
    return ["value"];
  });
  assert.deepEqual(reads, [1]);
  assert.deepEqual([...result.viewIndices], [1]);
});

test("shared CSV export escapes spreadsheet formulas and CSV syntax", () => {
  const core = loadSharedCore("../src/shared/csv-utils.js");

  assert.equal(core.escapeCsv("=1+1"), "'=1+1");
  assert.equal(core.escapeCsv("+cmd"), "'+cmd");
  assert.equal(core.escapeCsv("-cmd"), "'-cmd");
  assert.equal(core.escapeCsv("@cmd"), "'@cmd");
  assert.equal(core.escapeCsv("  =1+1"), "'  =1+1");
  assert.equal(core.escapeCsv('a,"b"'), '"a,""b"""');
  assert.equal(core.escapeCsv("safe"), "safe");
});

test("shared CSV export keeps numbers numeric instead of quoting them as text", () => {
  const core = loadSharedCore("../src/shared/csv-utils.js");

  for (const value of ["-5", "-0.25", "+1.5e3", "+42", "0"]) {
    assert.equal(core.escapeCsv(value), value, `${value} is a number, not a formula`);
  }
  // 真正像公式的内容仍然要转义
  assert.equal(core.escapeCsv("-1+2"), "'-1+2");
  assert.equal(core.escapeCsv("+86 138"), "'+86 138");
});

test("shared CSV export quotes everything the tolerant parser would reinterpret", () => {
  const core = loadSharedCore("../src/shared/csv-utils.js");

  assert.equal(core.escapeCsv("C:\\data\\"), '"C:\\data\\"');
  assert.equal(core.escapeCsv("[draft"), '"[draft"');
  assert.equal(core.escapeCsv("  {note"), '"  {note"');
  assert.equal(core.escapeCsv("```"), '"```"');
});

test("CSV speculation counts matching physical records and ignores CRLF and legacy trail bytes", () => {
  const { createCsvSpeculationLines } = loadSharedCore("../src/shared/csv-utils.js");
  const lines = createCsvSpeculationLines(0x7c, true);
  lines.reset(1, false);
  lines.track(0x7c);
  lines.track(0x61);
  assert.equal(lines.finishLine(0x0d, 3), false);
  assert.equal(lines.finishLine(0x0a, 3), false);
  for (const code of [0xba, 0x7c, 0x7c, 0x62, 0x7c, 0x63]) lines.track(code);
  assert.equal(lines.contradictsAtEof(3), true);
  assert.equal(lines.finishLine(0x0a, 3), true);
});

test("shared filters evaluate values consistently for main thread and worker callers", () => {
  const core = loadSharedCore("../src/shared/filters.js");
  const filters = [
    {
      columnIndex: 0,
      mode: "exclude",
      values: new Set(["blocked"]),
      condition: { type: "contains", value: "a" },
    },
    {
      columnIndex: 1,
      mode: "all",
      values: new Set(),
      condition: { type: "list-token-count-gte", value: "2" },
    },
  ];

  assert.equal(core.rowPassesColumnFilters(["alpha", "x,y"], filters), true);
  assert.equal(core.rowPassesColumnFilters(["blocked", "x,y"], filters), false);
  assert.equal(core.rowPassesColumnFilters(["alpha", "x"], filters), false);
  assert.equal(core.evaluateColumnFilterCondition("42", { type: "number-gte", value: "40" }), true);
  assert.equal(core.evaluateColumnFilterCondition("AB-12", { type: "regex", value: "^AB-\\d+$" }), true);
  assert.equal(core.evaluateColumnFilterCondition("AB-12", { type: "regex", value: "[" }), false);
});

test("column profiles detect conservative types and strict dates", () => {
  const core = loadSharedCore("../src/shared/column-profile.js");

  assert.equal(core.classifyColumnProfileValue("42"), "integer");
  assert.equal(core.classifyColumnProfileValue("3.14"), "number");
  assert.equal(core.classifyColumnProfileValue("00123"), "text");
  assert.equal(core.classifyColumnProfileValue("2026-07-22"), "date");
  assert.equal(core.classifyColumnProfileValue("2026-02-30"), "text");
  assert.equal(core.classifyColumnProfileValue("是"), "boolean");
});

test("column profiles aggregate quality and numeric metrics in one pass", () => {
  const core = loadSharedCore("../src/shared/column-profile.js");
  const values = ["1", "2", "2", "3", "4", "5", "6", "7", "8", "9", "10", "bad", "  "];
  const profile = core.buildColumnProfile(values.length, (index) => values[index]);

  assert.equal(profile.type, "integer");
  assert.equal(profile.rowCount, 13);
  assert.equal(profile.emptyCount, 1);
  assert.equal(profile.nonEmptyCount, 12);
  assert.equal(profile.uniqueCount, 11);
  assert.equal(profile.duplicateRowCount, 2);
  assert.equal(profile.invalidCount, 1);
  assert.equal(profile.numeric.min, 1);
  assert.equal(profile.numeric.max, 10);
  assert.ok(Math.abs(profile.numeric.mean - 5.1818181818) < 1e-9);
  assert.equal(profile.topValues[0].value, "2");
  assert.equal(profile.topValues[0].count, 2);
});

test("column profiles bound high-cardinality value tracking", () => {
  const core = loadSharedCore("../src/shared/column-profile.js");
  const values = Array.from({ length: 101 }, (_, index) => `value-${index}`);
  const profile = core.buildColumnProfile(values.length, (index) => values[index], { exactValueLimit: 100 });

  assert.equal(profile.uniqueCount, null);
  assert.equal(profile.uniqueLowerBound, 101);
  assert.equal(profile.valueCountApproximate, true);
  assert.ok(profile.topValues.length <= 10);
});

test("mixed column profiles retain a dominant type for anomaly filtering", () => {
  const core = loadSharedCore("../src/shared/column-profile.js");
  const values = ["1", "2", "3", "bad"];
  const profile = core.buildColumnProfile(values.length, (index) => values[index]);

  assert.equal(profile.type, "mixed");
  assert.equal(profile.dominantType, "integer");
  assert.equal(profile.invalidCount, 1);
});

test("profile filters keep empty and type-invalid values", () => {
  const core = loadSharedCore("../src/shared/column-profile.js", "../src/shared/filters.js");

  assert.equal(core.evaluateColumnFilterCondition("   ", { type: "empty" }), true);
  assert.equal(core.evaluateColumnFilterCondition("12", { type: "profile-invalid", value: "number" }), false);
  assert.equal(core.evaluateColumnFilterCondition("oops", { type: "profile-invalid", value: "number" }), true);
  assert.equal(core.evaluateColumnFilterCondition("", { type: "profile-invalid", value: "number" }), false);
});

test("shared issue analysis reports duplicates, sparse rows, and long fields", () => {
  const core = loadSharedCore("../src/shared/issues.js");
  const parsed = core.analyzeRows(
    ["id", "name", "name"],
    [
      ["1", "Alice", "QA"],
      ["2", "", ""],
      ["3", "Bob", "x".repeat(8)],
    ],
    { longFieldThreshold: 8 },
  );

  assert.equal(parsed.duplicateColumns.length, 1);
  assert.equal(parsed.duplicateColumns[0].columnName, "name");
  assert.equal(parsed.sparseRows.length, 1);
  assert.equal(parsed.sparseRows[0].rowNumber, 3);
  assert.equal(parsed.longFields.length, 1);
  assert.equal(parsed.longFields[0].columnName, "name");
});

test("Excel helpers trim inflated blank worksheet ranges", () => {
  const core = loadSharedCore("../src/shared/excel-utils.js");
  const sheet = [];
  sheet[0] = [];
  sheet[0][0] = { v: "id" };
  sheet[1] = [];
  sheet[1][0] = { v: "1" };
  sheet[1][2] = { v: "Alice" };
  sheet[999] = [];
  sheet[999][99] = { v: "   " };
  sheet["!ref"] = "A1:CV1000";

  const range = core.trimExcelSheetRefToContent(sheet);

  assert.equal(JSON.stringify(range), JSON.stringify({ s: { r: 0, c: 0 }, e: { r: 1, c: 2 } }));
  assert.equal(sheet["!ref"], "A1:C2");
  assert.equal(
    JSON.stringify(core.trimExcelMatrixToContent([
      ["id", "", ""],
      ["1", "", "Alice"],
      ["", "", ""],
    ])),
    JSON.stringify([
      ["id", "", ""],
      ["1", "", "Alice"],
    ]),
  );
});

test("Excel helpers trim six-figure and million-row inflated worksheet ranges", () => {
  const core = loadSharedCore("../src/shared/excel-utils.js");

  for (const inflatedRowCount of [100_000, 1_000_000]) {
    const sheet = [];
    for (let index = 0; index < 10; index += 1) {
      sheet[index] = [{ v: index === 0 ? "id" : String(index) }, { v: index === 0 ? "name" : `row-${index}` }];
    }
    sheet["!ref"] = `A1:B${inflatedRowCount}`;

    const range = core.trimExcelSheetRefToContent(sheet);

    assert.equal(
      JSON.stringify(range),
      JSON.stringify({ s: { r: 0, c: 0 }, e: { r: 9, c: 1 } }),
      `should ignore blank rows up to ${inflatedRowCount}`,
    );
    assert.equal(sheet["!ref"], "A1:B10");
  }
});

test("shared filters match a whole value against a pasted list, not a substring", () => {
  const core = loadSharedCore("../src/shared/filters.js");
  const inList = (value, list) => core.evaluateColumnFilterCondition(value, { type: "in-list", value: list });

  // 用户场景：列里有 a / ab / abc / b / bc，只要 ab 和 bc
  const column = ["a", "ab", "abc", "b", "bc"];
  assert.deepEqual(column.filter((value) => inList(value, "ab, bc")), ["ab", "bc"]);
  // contains 做不到这件事，正是这个条件存在的理由
  assert.deepEqual(
    column.filter((value) => core.evaluateColumnFilterCondition(value, { type: "contains", value: "ab" })),
    ["ab", "abc"],
  );

  // 分隔符：逗号（含全角）、分号（含全角）、换行、Tab 都算
  assert.deepEqual(column.filter((value) => inList(value, "ab；bc")), ["ab", "bc"]);
  assert.deepEqual(column.filter((value) => inList(value, "ab\nbc")), ["ab", "bc"]);
  assert.deepEqual(column.filter((value) => inList(value, "ab\tbc")), ["ab", "bc"]);
  assert.deepEqual(column.filter((value) => inList(value, " ab , bc ")), ["ab", "bc"], "逐项去首尾空白");

  // `/` 不能当分隔符，否则日期和路径会被切碎
  assert.equal(inList("2024/01/02", "2024/01/02, 2024/01/03"), true);
  assert.equal(inList("2024/01/04", "2024/01/02, 2024/01/03"), false);
  // `|` 同理
  assert.equal(inList("a|b", "a|b"), true);

  // 与 contains 口径一致：不区分大小写；单元格首尾空白不影响比对
  assert.equal(inList("AB", "ab"), true);
  assert.equal(inList("  ab  ", "ab"), true);

  // 取反
  assert.deepEqual(
    column.filter((value) => core.evaluateColumnFilterCondition(value, { type: "not-in-list", value: "ab, bc" })),
    ["a", "abc", "b"],
  );

  // 切不出任何值时当作没设条件，不能把整列筛空
  for (const empty of ["", "   ", ",,;", "\n"]) {
    assert.equal(core.normalizeColumnFilterCondition({ type: "in-list", value: empty }), null, JSON.stringify(empty));
    assert.equal(inList("anything", empty), true, JSON.stringify(empty));
  }
});

test("shared filters match any of several substrings without a regex", () => {
  const core = loadSharedCore("../src/shared/filters.js");
  const any = (value, list) => core.evaluateColumnFilterCondition(value, { type: "contains-any", value: list });
  const none = (value, list) => core.evaluateColumnFilterCondition(value, { type: "not-contains-any", value: list });

  const column = ["a", "ab", "abc", "b", "bc"];
  // 「等于任一」要的是整值，「包含任一」要的是子串——同一份输入，两种答案
  assert.deepEqual(column.filter((value) => any(value, "ab, bc")), ["ab", "abc", "bc"]);
  assert.deepEqual(
    column.filter((value) => core.evaluateColumnFilterCondition(value, { type: "in-list", value: "ab, bc" })),
    ["ab", "bc"],
  );
  assert.deepEqual(column.filter((value) => none(value, "ab, bc")), ["a", "b"]);

  // 与单值 contains 一致：不区分大小写，单元格不做 trim 也不影响子串判断
  assert.equal(any("XYZ-AB-1", "ab"), true);
  assert.equal(any("  padded  ", "padded"), true);
  // 空单元格不含任何子串，所以「不包含任一」会保留它，与 not-contains 口径相同
  assert.equal(none("", "ab"), true);
  assert.equal(core.evaluateColumnFilterCondition("", { type: "not-contains", value: "ab" }), true);

  // 分隔符与空输入的处理和「等于任一」共用同一套
  assert.deepEqual(column.filter((value) => any(value, "ab；bc")), ["ab", "abc", "bc"]);
  assert.equal(any("2024/01/02", "2024/01/02"), true, "`/` 不能当分隔符");
  for (const empty of ["", "   ", ",,;"]) {
    assert.equal(core.normalizeColumnFilterCondition({ type: "contains-any", value: empty }), null);
    assert.equal(any("anything", empty), true);
  }
});

test("shared view query filters, searches, sorts and windows from one request", () => {
  const core = loadSharedCore("../src/shared/filters.js");
  const rows = [["b", "x"], ["a", "x"], ["c", "y"], ["a", ""], ["d", "x"]];
  const getRow = (index) => rows[index];
  const duplicates = (columnIndex) => core.findDuplicateColumnValues(rows.length, getRow, columnIndex);
  const run = (request) => JSON.parse(JSON.stringify(core.runViewQuery(request, rows.length, getRow, duplicates)));

  assert.deepEqual(run({ duplicateColumns: [0] }), { viewIndices: [1, 3], matchedRows: [] });
  assert.deepEqual(
    run({ query: "X", selectedColumn: 1, matchedOnly: true, hiddenRows: [4], sort: { column: 0, direction: "asc" } }),
    { viewIndices: [1, 0], matchedRows: [0, 1] },
  );
  assert.deepEqual(run({ query: "X", selectedColumn: -1, caseSensitive: true }), { viewIndices: [0, 1, 2, 3, 4], matchedRows: [] });
  assert.deepEqual(
    run({ filters: [{ columnIndex: 1, mode: "exclude", values: ["y"] }], rowWindow: { mode: "range", start: 2, end: 3 } }),
    { viewIndices: [1, 3], matchedRows: [] },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(core.listColumnUniqueValues(rows.length, getRow, 1))),
    [{ value: "", count: 1 }, { value: "x", count: 3 }, { value: "y", count: 1 }],
  );
});
