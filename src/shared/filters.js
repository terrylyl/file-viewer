function normalizeForSearch(value, caseSensitive) {
  const text = value == null ? "" : String(value);
  return caseSensitive ? text : text.toLocaleLowerCase();
}

function compareCells(a, b) {
  const left = a == null ? "" : String(a);
  const right = b == null ? "" : String(b);
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (left.trim() !== "" && right.trim() !== "" && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

function normalizeColumnFilterCondition(condition) {
  if (!condition || typeof condition !== "object") return null;
  const type = String(condition.type || "");
  if (type === "empty") return { type };
  if (type === "non-empty") return { type };
  if (type === "profile-invalid") {
    const value = String(condition.value || "");
    return ["boolean", "integer", "number", "date", "text"].includes(value) ? { type, value } : null;
  }
  if (type === "contains" || type === "not-contains" || type === "regex") {
    const value = String(condition.value ?? "").trim();
    return value ? { type, value } : null;
  }
  if (["in-list", "not-in-list", "contains-any", "not-contains-any"].includes(type)) {
    const value = String(condition.value ?? "");
    // 一个都切不出来（只填了分隔符或空白）就当没设条件，与其它文本条件口径一致
    return tokenizeConditionListInput(value).length ? { type, value } : null;
  }
  if (type === "list-token-count-gte" || type === "distinct-list-token-count-gte") {
    const rawValue = condition.value ?? condition.min;
    if (String(rawValue ?? "").trim() === "") return null;
    const count = Number(rawValue);
    return Number.isFinite(count) && count >= 0 ? { type, value: String(Math.floor(count)) } : null;
  }
  if (["number-gt", "number-gte", "number-lt", "number-lte", "number-eq"].includes(type)) {
    const rawValue = String(condition.value ?? "").trim();
    if (!rawValue) return null;
    const value = Number(rawValue);
    return Number.isFinite(value) ? { type, value: rawValue } : null;
  }
  return null;
}

function tokenizeListCellValue(value) {
  const text = value == null ? "" : String(value).trim();
  if (!text) return [];
  const inner = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  return inner
    .split(/[,\uFF0C;；|/\r\n]+/)
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function normalizeForConditionText(value) {
  return String(value == null ? "" : value).toLocaleLowerCase();
}

// 「等于任一」切的是使用者输入的一串值，不是单元格里的列表内容，所以不复用
// tokenizeListCellValue：那边把 `/` 和 `|` 也当分隔符，会切碎 2024/01/02 这类
// 日期和路径。这里只认逗号、分号、换行和 Tab——从表格里复制一列粘过来正好是这些。
function tokenizeConditionListInput(value) {
  return String(value == null ? "" : value)
    .split(/[,，;；\t\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function compareNumberCondition(cellValue, condition) {
  const left = Number(String(cellValue == null ? "" : cellValue).trim());
  const right = Number(condition.value);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (condition.type === "number-gt") return left > right;
  if (condition.type === "number-gte") return left >= right;
  if (condition.type === "number-lt") return left < right;
  if (condition.type === "number-lte") return left <= right;
  if (condition.type === "number-eq") return left === right;
  return true;
}

function evaluateColumnFilterCondition(value, condition) {
  const normalized = normalizeColumnFilterCondition(condition);
  if (!normalized) return true;
  const text = String(value == null ? "" : value);
  if (normalized.type === "empty") return text.trim() === "";
  if (normalized.type === "non-empty") return text.trim() !== "";
  if (normalized.type === "profile-invalid") {
    return text.trim() !== "" && !columnProfileValueMatchesType(text, normalized.value);
  }
  if (normalized.type === "contains") {
    return normalizeForConditionText(text).includes(normalizeForConditionText(normalized.value));
  }
  if (normalized.type === "not-contains") {
    return !normalizeForConditionText(text).includes(normalizeForConditionText(normalized.value));
  }
  if (normalized.type === "regex") {
    try {
      return new RegExp(normalized.value).test(text);
    } catch {
      return false;
    }
  }
  if (normalized.type === "in-list" || normalized.type === "not-in-list") {
    // 整值相等（去首尾空白），不是子串：`ab` 不应该把 `abc` 带进来。
    // 与 contains 一样不区分大小写。
    const needle = normalizeForConditionText(text.trim());
    const hit = tokenizeConditionListInput(normalized.value)
      .some((item) => normalizeForConditionText(item) === needle);
    return normalized.type === "in-list" ? hit : !hit;
  }
  if (normalized.type === "contains-any" || normalized.type === "not-contains-any") {
    // 子串命中任意一项即可。单元格不做 trim，与单值的 contains 保持一致。
    const haystack = normalizeForConditionText(text);
    const hit = tokenizeConditionListInput(normalized.value)
      .some((item) => haystack.includes(normalizeForConditionText(item)));
    return normalized.type === "contains-any" ? hit : !hit;
  }
  if (normalized.type === "list-token-count-gte" || normalized.type === "distinct-list-token-count-gte") {
    const tokens = tokenizeListCellValue(value);
    const count = normalized.type === "distinct-list-token-count-gte" ? new Set(tokens).size : tokens.length;
    return count >= Number(normalized.value);
  }
  if (normalized.type.startsWith("number-")) {
    return compareNumberCondition(value, normalized);
  }
  return true;
}

function columnFilterAllowsValue(filter, value) {
  if (!filter) return true;
  if (filter.mode === "all") return true;
  if (filter.allowedValues) return filter.allowedValues.has(value);
  const values = filter.valueSet || new Set(filter.values || []);
  if (filter.mode === "exclude") return !values.has(value);
  return values.has(value);
}

function rowPassesColumnFilters(row, activeColumnFilters = []) {
  for (const entry of activeColumnFilters) {
    const columnIndex = Number(entry.columnIndex);
    const filter = entry.filter || entry;
    const value = row[columnIndex] == null ? "" : String(row[columnIndex]);
    if (!columnFilterAllowsValue(filter, value)) return false;
    if (!evaluateColumnFilterCondition(value, filter.condition)) return false;
  }
  return true;
}

function normalizeRowWindow(rowWindow) {
  if (!rowWindow || typeof rowWindow !== "object") return { mode: "all" };
  if (rowWindow.mode === "first") {
    const count = Math.floor(Number(rowWindow.count));
    return Number.isFinite(count) && count > 0 ? { mode: "first", count } : { mode: "all" };
  }
  if (rowWindow.mode === "range") {
    const start = Math.floor(Number(rowWindow.start));
    const end = Math.floor(Number(rowWindow.end));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) return { mode: "all" };
    return { mode: "range", start, end };
  }
  return { mode: "all" };
}

function applyRowWindow(rowIndexes, rowWindow) {
  const normalized = normalizeRowWindow(rowWindow);
  if (normalized.mode === "first") return rowIndexes.slice(0, normalized.count);
  if (normalized.mode === "range") return rowIndexes.slice(normalized.start - 1, normalized.end);
  return rowIndexes;
}
