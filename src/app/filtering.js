function getColumnUniqueValues(columnIndex) {
  return getCachedColumnUniqueValues(columnIndex);
}

function invalidateColumnValueCache(columnIndex = null) {
  if (columnIndex == null) {
    state.columnValueCache.clear();
    state.columnValueTruncated.clear();
    state.columnValuePending.clear();
    state.columnValueTokens.clear();
    return;
  }
  const cacheKey = String(columnIndex);
  state.columnValueCache.delete(cacheKey);
  state.columnValueTruncated.delete(cacheKey);
  state.columnValuePending.delete(cacheKey);
  state.columnValueTokens.delete(cacheKey);
}

function invalidateColumnProfileCache(columnIndex = null) {
  if (columnIndex == null) {
    state.columnProfileCache.clear();
    state.columnProfilePending.clear();
    state.columnProfileTokens.clear();
    return;
  }
  const cacheKey = String(columnIndex);
  state.columnProfileCache.delete(cacheKey);
  state.columnProfilePending.delete(cacheKey);
  state.columnProfileTokens.delete(cacheKey);
}

function computeColumnUniqueValuesSync(columnIndex) {
  return listColumnUniqueValues(state.rows.length, (rowIndex) => state.rows[rowIndex], columnIndex);
}

function shouldUseAsyncColumnUniqueValues(columnIndex) {
  return (
    Number.isInteger(columnIndex) &&
    (isLargeDataMode() || state.rows.length >= COLUMN_UNIQUE_WORKER_THRESHOLD) &&
    canUseQueryWorker()
  );
}

function requestColumnUniqueValues(columnIndex) {
  const cacheKey = String(columnIndex);
  if (state.columnValuePending.has(cacheKey)) return;
  const token = state.columnValueTokenCounter + 1;
  state.columnValueTokenCounter = token;
  state.columnValuePending.add(cacheKey);
  state.columnValueTokens.set(cacheKey, token);
  const worker = isLargeDataMode() ? state.largeDataWorker : state.queryWorker;
  worker.postMessage({
    kind: "unique-values",
    token,
    ...(isLargeDataMode() ? {} : { version: state.queryRowsVersion }),
    columnIndex,
  });
}

// 两个 Worker 的唯一值回执都走这里：完成、失败、被取消三条路径都要释放该列的 pending，
// 否则 requestColumnUniqueValues 会一直以为请求还在路上而拒绝重发。
function applyColumnValueReply(message) {
  const type = String(message.type || "");
  if (!type.startsWith("unique-values-")) return false;
  const columnKey = String(message.columnIndex);
  if (message.token !== state.columnValueTokens.get(columnKey)) return true;
  state.columnValuePending.delete(columnKey);
  state.columnValueTokens.delete(columnKey);
  if (type === "unique-values-complete") {
    state.columnValueCache.set(columnKey, message.values || []);
    if (message.truncated) state.columnValueTruncated.add(columnKey);
    else state.columnValueTruncated.delete(columnKey);
  }
  if (state.columnFilterMenu.columnIndex !== message.columnIndex) return true;
  if (type === "unique-values-error") els.columnFilterSummary.textContent = `本列值统计失败：${message.message}`;
  // 被取消时菜单还停在这一列，重新渲染会重新发起统计。
  else renderColumnFilterValues();
  return true;
}

function isColumnValuePending(columnIndex) {
  return state.columnValuePending.has(String(columnIndex));
}

function getCachedColumnUniqueValues(columnIndex) {
  const cacheKey = String(columnIndex);
  const cached = state.columnValueCache.get(cacheKey);
  if (cached) return cached;
  if (shouldUseAsyncColumnUniqueValues(columnIndex)) {
    requestColumnUniqueValues(columnIndex);
    return [];
  }
  const values = computeColumnUniqueValuesSync(columnIndex);
  state.columnValueCache.set(cacheKey, values);
  return values;
}

function getColumnFilter(columnIndex) {
  return state.columnFilters[String(columnIndex)] || null;
}

function hasColumnFilter(columnIndex) {
  return Boolean(getColumnFilter(columnIndex)) || state.duplicateFilters.has(columnIndex);
}

function hasColumnFilterCondition(filter) {
  return Boolean(normalizeColumnFilterCondition(filter?.condition));
}

// 「等于任一 / 不等于任一 / 包含任一 / 不包含任一」共用同一种输入：一串候选值。
function isColumnFilterListConditionType(type) {
  return type === "in-list" || type === "not-in-list" || type === "contains-any" || type === "not-contains-any";
}

function columnFilterConditionNeedsValue(type) {
  return type !== "" && type !== "empty" && type !== "non-empty" && type !== "duplicate";
}

function getColumnFilterConditionValueLabel(type) {
  if (type === "contains" || type === "not-contains") return "匹配文本";
  if (isColumnFilterListConditionType(type)) return "值列表";
  if (type === "regex") return "正则表达式";
  if (type === "profile-invalid") return "目标类型";
  if (type === "list-token-count-gte" || type === "distinct-list-token-count-gte") return "元素数阈值";
  if (type.startsWith("number-")) return "比较数值";
  return "参数";
}

function getColumnFilterConditionValuePlaceholder(type) {
  if (type === "contains" || type === "not-contains") return "输入要匹配的文本";
  if (isColumnFilterListConditionType(type)) return "ab, bc（逗号、分号、换行分隔）";
  if (type === "regex") return "例如 ^AB-\\d+$";
  if (type === "profile-invalid") return "number / date / text";
  if (type.startsWith("number-")) return "输入数字";
  if (type === "list-token-count-gte" || type === "distinct-list-token-count-gte") return "2";
  return "不需要参数";
}

function getColumnFilterConditionHint(type) {
  if (type === "duplicate") return "保留本列中出现至少两次的非空值行；重复范围按整份表格计算。";
  if (type === "empty") return "只保留空字符串或仅包含空白字符的单元格。";
  if (type === "non-empty") return "保留去除空白后仍有内容的单元格。";
  if (type === "profile-invalid") return "保留无法按列画像主要类型解析的非空单元格。";
  if (type === "contains" || type === "not-contains") return "文本条件默认不区分大小写。";
  if (type === "in-list" || type === "not-in-list") return "按整个值精确比对，不是子串；不区分大小写。可直接粘贴一列值，逗号、分号、换行或 Tab 分隔均可。";
  if (type === "contains-any" || type === "not-contains-any") return "只要命中其中任意一项子串即算匹配；不区分大小写。可直接粘贴一列值，逗号、分号、换行或 Tab 分隔均可。";
  if (type === "regex") return "输入 JavaScript 正则表达式；表达式无效时不会匹配行。";
  if (type === "list-token-count-gte" || type === "distinct-list-token-count-gte") return "自动识别 `[a,b,c]`、`a,b,c`、`e,f` 等列表值；无分隔符文本按单个元素处理。";
  if (type.startsWith("number-")) return "仅保留能按数字解析并满足比较条件的单元格。";
  return "可与下方值勾选同时生效。";
}

// 条件值是单行 input，浏览器会把换行直接吞掉且不补分隔符（"a\nb" → "ab"）。
// 从表格里复制一列粘进来正好是换行分隔的，不拦的话会粘成一个垃圾值、静默筛出 0 行。
// 只对列表类条件生效，别的条件保持原生粘贴行为。
function normalizePastedConditionList(event) {
  const type = els.columnConditionOperatorSelect.value;
  if (!isColumnFilterListConditionType(type)) return;
  const pasted = event.clipboardData?.getData("text/plain") || "";
  if (!/[\r\n\t]/.test(pasted)) return;
  event.preventDefault();
  const input = els.columnConditionValueInput;
  const joined = pasted.split(/[\r\n\t]+/).map((item) => item.trim()).filter(Boolean).join(", ");
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = `${input.value.slice(0, start)}${joined}${input.value.slice(end)}`;
  const caret = start + joined.length;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function getColumnFilterConditionLabel(condition) {
  const normalized = normalizeColumnFilterCondition(condition);
  if (!normalized) return "";
  if (normalized.type === "empty") return "空值";
  if (normalized.type === "non-empty") return "非空";
  if (normalized.type === "profile-invalid") return "画像异常值";
  if (normalized.type === "contains") return `包含“${normalized.value}”`;
  if (normalized.type === "not-contains") return `不包含“${normalized.value}”`;
  if (isColumnFilterListConditionType(normalized.type)) {
    const items = tokenizeConditionListInput(normalized.value);
    const prefix = { "in-list": "等于", "not-in-list": "不等于", "contains-any": "包含", "not-contains-any": "不包含" }[normalized.type];
    // 胶囊条和摘要都用这个标签，值一多会把一行撑爆，所以只列前两个再带总数
    const shown = items.slice(0, 2).map((item) => `“${item}”`).join("、");
    return items.length > 2 ? `${prefix} ${shown} 等 ${items.length} 个值` : `${prefix} ${shown}`;
  }
  if (normalized.type === "regex") return `正则 /${normalized.value}/`;
  if (normalized.type === "list-token-count-gte") return `列表元素数 ≥ ${normalized.value}`;
  if (normalized.type === "distinct-list-token-count-gte") return `不同列表元素数 ≥ ${normalized.value}`;
  if (normalized.type === "number-gt") return `数值 > ${normalized.value}`;
  if (normalized.type === "number-gte") return `数值 ≥ ${normalized.value}`;
  if (normalized.type === "number-lt") return `数值 < ${normalized.value}`;
  if (normalized.type === "number-lte") return `数值 ≤ ${normalized.value}`;
  if (normalized.type === "number-eq") return `数值 = ${normalized.value}`;
  return "";
}

function cloneColumnFilter(filter) {
  if (!filter) return null;
  const condition = normalizeColumnFilterCondition(filter.condition);
  return {
    mode: filter.mode === "exclude" ? "exclude" : filter.mode === "all" ? "all" : "include",
    values: new Set(filter.values || []),
    condition,
  };
}

function isColumnFilterValueSelected(columnIndex, value) {
  const filter = getColumnFilter(columnIndex);
  if (!filter) return true;
  if (filter.mode === "all") return true;
  if (filter.mode === "exclude") return !filter.values.has(value);
  return filter.values.has(value);
}

function getColumnFilterSelectedCount(columnIndex, allValues) {
  const filter = getColumnFilter(columnIndex);
  if (!filter) return allValues.length;
  if (filter.mode === "all") return allValues.length;
  if (filter.mode === "exclude") return Math.max(0, allValues.length - filter.values.size);
  return Math.min(filter.values.size, allValues.length);
}

function normalizeColumnFilter(columnIndex, filter, allValues = getColumnUniqueValues(columnIndex)) {
  const key = String(columnIndex);
  const next = cloneColumnFilter(filter);
  if (!next) {
    delete state.columnFilters[key];
    return;
  }
  const hasCondition = hasColumnFilterCondition(next);
  if (next.mode === "all") {
    if (hasCondition) state.columnFilters[key] = next;
    else delete state.columnFilters[key];
    return;
  }
  if (next.mode === "exclude") {
    if (!next.values.size && !hasCondition) delete state.columnFilters[key];
    else state.columnFilters[key] = next;
    return;
  }
  const selectedEveryValue = allValues.length > 0 && allValues.every((item) => next.values.has(item.value));
  if (selectedEveryValue && !hasCondition) {
    delete state.columnFilters[key];
    return;
  }
  if (selectedEveryValue && hasCondition) {
    state.columnFilters[key] = { mode: "all", values: new Set(), condition: next.condition };
    return;
  }
  state.columnFilters[key] = next;
}

function updateColumnFilterValue(columnIndex, value, checked, allValues = getColumnUniqueValues(columnIndex)) {
  let next = cloneColumnFilter(getColumnFilter(columnIndex));
  if (!next) {
    if (checked) return;
    next = { mode: "exclude", values: new Set([value]) };
  } else if (next.mode === "all") {
    if (checked) return;
    next.mode = "exclude";
    next.values = new Set([value]);
  } else if (next.mode === "exclude") {
    if (checked) next.values.delete(value);
    else next.values.add(value);
  } else if (checked) {
    next.values.add(value);
  } else {
    next.values.delete(value);
  }
  normalizeColumnFilter(columnIndex, next, allValues);
}

function updateColumnFilterValues(columnIndex, items, checked, allValues = getColumnUniqueValues(columnIndex)) {
  if (checked && items.length === allValues.length) {
    const current = cloneColumnFilter(getColumnFilter(columnIndex));
    if (hasColumnFilterCondition(current)) {
      current.mode = "all";
      current.values = new Set();
      normalizeColumnFilter(columnIndex, current, allValues);
    } else {
      delete state.columnFilters[String(columnIndex)];
    }
    return;
  }
  const itemValues = items.map((item) => item.value);
  let next = cloneColumnFilter(getColumnFilter(columnIndex));
  if (!next) {
    if (checked) return;
    next = itemValues.length === allValues.length
      ? { mode: "include", values: new Set() }
      : { mode: "exclude", values: new Set(itemValues) };
  } else if (next.mode === "all") {
    if (checked) return;
    next.mode = itemValues.length === allValues.length ? "include" : "exclude";
    next.values = itemValues.length === allValues.length ? new Set() : new Set(itemValues);
  } else if (next.mode === "exclude") {
    for (const value of itemValues) {
      if (checked) next.values.delete(value);
      else next.values.add(value);
    }
  } else {
    for (const value of itemValues) {
      if (checked) next.values.add(value);
      else next.values.delete(value);
    }
  }
  normalizeColumnFilter(columnIndex, next, allValues);
}

function clearColumnFilter(columnIndex) {
  if (columnIndex < 0) return;
  delete state.columnFilters[String(columnIndex)];
  state.duplicateFilters.delete(columnIndex);
}

function clearAllColumnFilters() {
  state.columnFilters = {};
  state.duplicateFilters = new Set();
}

function appendActiveFilterChip(label, onRemove) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "filter-chip";
  // 文字和「×」分开放：标签太长要截断时，只能截文字，删除标记必须留着
  const text = document.createElement("span");
  text.className = "filter-chip-label";
  text.textContent = label;
  const remove = document.createElement("span");
  remove.className = "filter-chip-remove";
  remove.setAttribute("aria-hidden", "true");
  remove.textContent = "×";
  button.append(text, remove);
  button.title = `移除：${label}`;
  button.setAttribute("aria-label", `移除：${label}`);
  button.addEventListener("click", onRemove);
  els.activeFilterChips.appendChild(button);
}

function renderActiveFilterBar() {
  els.activeFilterChips.innerHTML = "";
  const searchActive = Boolean(els.searchInput.value && els.matchedOnlyInput.checked);
  if (searchActive) {
    const scope = Number(els.searchColumnSelect.value);
    const scopeLabel = scope >= 0 ? state.headers[scope] || `列 ${scope + 1}` : "全部列";
    appendActiveFilterChip(`搜索 · ${scopeLabel} · ${els.searchInput.value}`, () => {
      els.searchInput.value = "";
      els.matchedOnlyInput.checked = false;
      recomputeView();
      renderDetail();
    });
  }

  for (const [columnKey, filter] of Object.entries(state.columnFilters)) {
    const columnIndex = Number(columnKey);
    const header = state.headers[columnIndex] || `列 ${columnIndex + 1}`;
    const condition = getColumnFilterConditionLabel(normalizeColumnFilterCondition(filter?.condition));
    const valueLabel = filter?.mode === "include"
      ? `${filter.values?.size || 0} 个值`
      : filter?.mode === "exclude"
        ? `排除 ${filter.values?.size || 0} 个值`
        : "值筛选";
    appendActiveFilterChip(`${header} · ${condition || valueLabel}`, () => {
      delete state.columnFilters[String(columnIndex)];
      recomputeView();
    });
  }

  for (const columnIndex of state.duplicateFilters) {
    const header = state.headers[columnIndex] || `列 ${columnIndex + 1}`;
    appendActiveFilterChip(`${header} · 重复值`, () => {
      state.duplicateFilters.delete(columnIndex);
      recomputeView();
    });
  }

  if (state.hiddenRows.size) {
    appendActiveFilterChip(`排除 ${state.hiddenRows.size.toLocaleString()} 行`, showHiddenRows);
  }

  if (state.sort.column >= 0 && state.sort.direction !== "none") {
    const direction = state.sort.direction === "asc" ? "升序" : "降序";
    appendActiveFilterChip(`${state.headers[state.sort.column] || "列"} · ${direction}`, () => {
      state.sort = { column: -1, direction: "none" };
      recomputeView();
    });
  }


  const rowWindow = normalizeRowWindow(state.rowWindow);
  if (rowWindow.mode === "first") {
    appendActiveFilterChip(`前 ${rowWindow.count.toLocaleString()} 行`, clearRowWindow);
  } else if (rowWindow.mode === "range") {
    appendActiveFilterChip(`第 ${rowWindow.start.toLocaleString()}～${rowWindow.end.toLocaleString()} 行`, clearRowWindow);
  }

  const hasActiveItems = Boolean(els.activeFilterChips.children.length);
  els.activeFilterBar.classList.toggle("visible", hasActiveItems);
  els.activeFilterBar.setAttribute("aria-hidden", String(!hasActiveItems));
}

function renderFilteredRowStats() {
  const hiddenCount = state.hiddenRows.size;
  const filterCount = new Set([
    ...Object.keys(state.columnFilters),
    ...[...state.duplicateFilters].map(String),
  ]).size;
  const searchActive = Boolean(els.searchInput.value && els.matchedOnlyInput.checked);
  const rowWindowActive = normalizeRowWindow(state.rowWindow).mode !== "all";
  const parts = [`${state.viewIndices.length.toLocaleString()} / ${state.rows.length.toLocaleString()} 行`];
  if (filterCount) parts.push(`${filterCount} 列筛选`);
  if (searchActive) parts.push("搜索筛选");
  if (hiddenCount) parts.push(`排除 ${hiddenCount.toLocaleString()} 行`);
  if (rowWindowActive) parts.push("行范围");
  els.filteredRowStats.textContent = parts.join(" · ");
  els.filteredRowStats.classList.toggle("warning", filterCount > 0 || searchActive || hiddenCount > 0 || rowWindowActive);
  renderActiveFilterBar();
  updateExportPanel();
}

function excludeRows(rowIndexes, sourceLabel = "所选") {
  const rowsToHide = [...new Set(rowIndexes || [])].filter((rowIndex) => Number.isInteger(rowIndex));
  if (!rowsToHide.length) return;
  const previousHiddenRows = new Set(state.hiddenRows);
  for (const rowIndex of rowsToHide) {
    state.hiddenRows.add(rowIndex);
  }
  recomputeView();
  showToast(`已从${sourceLabel}中排除 ${rowsToHide.length.toLocaleString()} 行`, {
    actionLabel: "撤销",
    onAction: () => {
      state.hiddenRows = previousHiddenRows;
      recomputeView();
    },
  });
}

function getSelectedRowIndexes() {
  const endpoints = getSelectionEndpoints();
  if (!endpoints) return [];
  return state.viewIndices.slice(endpoints.startRowPosition, endpoints.endRowPosition + 1);
}

function excludeSelectedRows() {
  excludeRows(getSelectedRowIndexes());
}

function excludeSelectedRow() {
  if (!state.selected) return;
  excludeRows([state.selected.rowIndex], "当前视图");
}

function showHiddenRows() {
  const previousHiddenRows = new Set(state.hiddenRows);
  const restoredCount = previousHiddenRows.size;
  state.hiddenRows = new Set();
  recomputeView();
  renderColumnFilterValues();
  if (restoredCount) {
    showToast(`已恢复 ${restoredCount.toLocaleString()} 个已排除行`, {
      actionLabel: "撤销",
      onAction: () => {
        state.hiddenRows = previousHiddenRows;
        recomputeView();
      },
    });
  }
}

function clearAllFilters() {
  clearAllColumnFilters();
  state.hiddenRows = new Set();
  state.rowWindow = { mode: "all" };
  state.sort = { column: -1, direction: "none" };
  els.searchInput.value = "";
  els.searchColumnSelect.value = "-1";
  els.matchedOnlyInput.checked = false;
  closeColumnFilterMenu();
  closeRowFilterPopover();
  recomputeView();
  renderDetail();
  showToast("已清除筛选、搜索和排序");
}

function getRowWindowSummary(rowWindow = state.rowWindow) {
  const normalized = normalizeRowWindow(rowWindow);
  if (normalized.mode === "first") return `当前保留前 ${normalized.count.toLocaleString()} 行`;
  if (normalized.mode === "range") {
    return `当前保留第 ${normalized.start.toLocaleString()}～${normalized.end.toLocaleString()} 行`;
  }
  return "当前保留全部结果";
}

function syncRowFilterDraftControls() {
  const mode = els.rowFilterModeSelect.value;
  els.rowFilterCountLabel.hidden = mode !== "first";
  els.rowFilterRangeFields.hidden = mode !== "range";
  els.rowFilterStatus.classList.remove("error");
  if (mode === "first") {
    const count = Math.floor(Number(els.rowFilterCountInput.value));
    els.rowFilterStatus.textContent = Number.isFinite(count) && count > 0
      ? `将保留当前结果的前 ${count.toLocaleString()} 行`
      : "请输入大于 0 的行数";
  } else if (mode === "range") {
    const start = Math.floor(Number(els.rowFilterStartInput.value));
    const end = Math.floor(Number(els.rowFilterEndInput.value));
    els.rowFilterStatus.textContent = Number.isFinite(start) && Number.isFinite(end) && start > 0 && end >= start
      ? `将保留当前结果的第 ${start.toLocaleString()}～${end.toLocaleString()} 行`
      : "请输入有效范围，结束行不能小于起始行";
  } else {
    els.rowFilterStatus.textContent = "当前保留全部结果";
  }
}

function syncRowFilterControls() {
  const rowWindow = normalizeRowWindow(state.rowWindow);
  els.rowFilterModeSelect.value = rowWindow.mode;
  if (rowWindow.mode === "first") els.rowFilterCountInput.value = String(rowWindow.count);
  if (rowWindow.mode === "range") {
    els.rowFilterStartInput.value = String(rowWindow.start);
    els.rowFilterEndInput.value = String(rowWindow.end);
  }
  syncRowFilterDraftControls();
}

function closeRowFilterPopover() {
  els.rowFilterPopover.classList.remove("open");
  els.rowFilterButton.setAttribute("aria-expanded", "false");
}

function openRowFilterPopover(anchor = els.rowFilterButton) {
  if (els.rowFilterButton.disabled) return;
  closeClipboardImportPopover();
  closeAddColumnPopover();
  closeConcatenateColumnPopover();
  closeColumnFilterMenu();
  closeExportPopover();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  syncRowFilterControls();
  els.rowFilterPopover.classList.add("open");
  els.rowFilterButton.setAttribute("aria-expanded", "true");
  const rect = anchor.getBoundingClientRect();
  const width = els.rowFilterPopover.offsetWidth || 360;
  const height = els.rowFilterPopover.offsetHeight || 330;
  els.rowFilterPopover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  els.rowFilterPopover.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))}px`;
  setPopoverTransformOrigin(els.rowFilterPopover, rect);
  els.rowFilterModeSelect.focus();
}

function applyRowFilter() {
  const mode = els.rowFilterModeSelect.value;
  let next = { mode: "all" };
  if (mode === "first") {
    const count = Math.floor(Number(els.rowFilterCountInput.value));
    if (!Number.isFinite(count) || count < 1) {
      els.rowFilterStatus.textContent = "请输入大于 0 的行数";
      els.rowFilterStatus.classList.add("error");
      return;
    }
    next = { mode: "first", count };
  } else if (mode === "range") {
    const start = Math.floor(Number(els.rowFilterStartInput.value));
    const end = Math.floor(Number(els.rowFilterEndInput.value));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
      els.rowFilterStatus.textContent = "请输入有效范围，结束行不能小于起始行";
      els.rowFilterStatus.classList.add("error");
      return;
    }
    next = { mode: "range", start, end };
  }
  state.rowWindow = next;
  recomputeView();
  closeRowFilterPopover();
  showToast(getRowWindowSummary(next));
}

function clearRowWindow() {
  state.rowWindow = { mode: "all" };
  recomputeView();
  if (els.rowFilterPopover.classList.contains("open")) syncRowFilterControls();
}
