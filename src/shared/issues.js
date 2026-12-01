const DEFAULT_EMPTY_RATIO_THRESHOLD = 0.6;
const DEFAULT_ISSUE_LONG_FIELD_THRESHOLD = 50000;
const ISSUE_SAMPLE_MAX_CHARS = 300;

function createDatasetIssues(duplicateColumns = []) {
  return { inconsistentRows: [], sparseRows: [], longFields: [], duplicateColumns };
}

function createDatasetIssue(type, rowNumber, columnIndex, columnName, detail, sample) {
  return { type, rowNumber, columnIndex, columnName, detail, sample: String(sample ?? "").slice(0, ISSUE_SAMPLE_MAX_CHARS) };
}

function isSparseRow(emptyCount, columnCount, threshold = DEFAULT_EMPTY_RATIO_THRESHOLD) {
  return columnCount > 1 && emptyCount / columnCount >= threshold;
}

function normalizeHeaders(rawHeaders, columnCount) {
  const used = new Map();
  return Array.from({ length: columnCount }, (_, index) => {
    const name = rawHeaders[index] == null || rawHeaders[index] === "" ? `Column ${index + 1}` : String(rawHeaders[index]);
    const seen = used.get(name) || 0;
    used.set(name, seen + 1);
    return seen ? `${name} (${seen + 1})` : name;
  });
}

function detectDuplicateHeaderIssues(headers) {
  const groups = new Map();
  headers.forEach((header, index) => {
    const name = header == null || header === "" ? `Column ${index + 1}` : String(header);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(index);
  });
  return [...groups.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([columnName, columnIndexes]) => ({
      type: "重复列名",
      rowNumber: 1,
      columnIndex: columnIndexes[0],
      columnIndexes,
      columnName,
      detail: `列名出现 ${columnIndexes.length} 次：${columnIndexes.map((index) => index + 1).join(", ")}`,
      sample: columnName,
    }));
}

function appendRowIssues(issues, headers, row, index, options = {}) {
  if (!row) return;
  const expected = headers.length;
  const rowNumber = index + 2;
  const emptyRatioThreshold = options.emptyRatioThreshold ?? DEFAULT_EMPTY_RATIO_THRESHOLD;
  const longFieldThreshold = options.longFieldThreshold ?? DEFAULT_ISSUE_LONG_FIELD_THRESHOLD;
  if (row.length !== expected) {
    issues.inconsistentRows.push(createDatasetIssue(
      "列数不一致", rowNumber, -1, "", `期望 ${expected} 列，实际 ${row.length} 列`, row.join(","),
    ));
  }
  const emptyCount = row.filter((cell) => cell === "").length;
  if (isSparseRow(emptyCount, expected, emptyRatioThreshold)) {
    issues.sparseRows.push(createDatasetIssue(
      "空字段比例高", rowNumber, -1, "", `空字段 ${emptyCount}/${expected}`, row.join(","),
    ));
  }
  row.forEach((cell, col) => {
    const text = cell == null ? "" : String(cell);
    if (text.length >= longFieldThreshold) {
      issues.longFields.push(createDatasetIssue(
        "超长字段", rowNumber, col, headers[col] || `Column ${col + 1}`, `${text.length} 字符`, text,
      ));
    }
  });
}

function analyzeRows(headers, rows, options = {}) {
  const issues = createDatasetIssues(detectDuplicateHeaderIssues(headers));
  rows.forEach((row, index) => appendRowIssues(issues, headers, row, index, options));
  return issues;
}
