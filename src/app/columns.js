function updateSearchColumns() {
  const selectedValue = els.searchColumnSelect.value;
  els.searchColumnSelect.innerHTML = '<option value="-1">全部列</option>';
  state.headers.forEach((header, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${index + 1}. ${header}`;
    els.searchColumnSelect.appendChild(option);
  });
  const selectedIndex = Number(selectedValue);
  els.searchColumnSelect.value =
    selectedValue === "-1" || (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < state.headers.length)
      ? selectedValue
      : "-1";
}

function renderColumnPopover() {
  els.columnList.innerHTML = "";
  state.headers.forEach((header, index) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = state.visibleColumns[index];
    checkbox.addEventListener("change", () => {
      state.visibleColumns[index] = checkbox.checked;
      renderGrid();
    });
    const text = document.createElement("span");
    text.textContent = `${index + 1}. ${header}`;
    label.append(checkbox, text);
    els.columnList.appendChild(label);
  });
}

function renderColumnOverview() {
  els.columnOverview.innerHTML = "";
  if (!state.headers.length) {
    const empty = document.createElement("span");
    empty.className = "pill";
    empty.textContent = "未加载列";
    els.columnOverview.appendChild(empty);
    return;
  }

  state.headers.forEach((header, index) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = `pill column-profile-trigger${hasColumnFilter(index) ? " warning" : ""}`;
    pill.title = `查看“${header}”的列画像`;
    pill.textContent = `${index + 1}. ${header}`;
    pill.addEventListener("click", () => openColumnProfile(index));
    els.columnOverview.appendChild(pill);
  });
}

function getNextColumnName() {
  const used = new Set(state.headers);
  let index = state.headers.length + 1;
  let name = `新列 ${index}`;
  while (used.has(name)) {
    index += 1;
    name = `新列 ${index}`;
  }
  return name;
}

function getColumnOptionLabel(index) {
  const name = state.headers[index] || `Column ${index + 1}`;
  return `${index + 1}. ${name}`;
}

function normalizeConcatenateScheme(raw) {
  if (!raw || typeof raw !== "object") return null;
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((item) => ({
          sourceName: String(item.sourceName || "").trim(),
          alias: String(item.alias || "").trim(),
        }))
        .filter((item) => item.sourceName)
    : [];
  if (!items.length) return null;
  const outputName = String(raw.outputName || raw.name || "").trim() || "用户问题";
  const scheme = {
    name: String(raw.name || outputName).trim() || outputName,
    outputName,
    items,
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
  scheme.signature = getConcatenateSchemeSignature(scheme);
  return scheme;
}

function getConcatenateSchemeSignature(scheme) {
  return JSON.stringify({
    outputName: String(scheme.outputName || "").trim(),
    items: (scheme.items || []).map((item) => ({
      sourceName: String(item.sourceName || "").trim(),
      alias: String(item.alias || "").trim(),
    })),
  });
}

function getConcatenateSchemeLabel(scheme) {
  const sources = (scheme.items || []).map((item) => item.sourceName).filter(Boolean).join(" + ");
  return `${scheme.outputName || scheme.name || "用户问题"} · ${sources || "未命名方案"}`;
}

function loadConcatenateSchemes() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CONCATENATE_SCHEMES_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeConcatenateScheme)
      .filter(Boolean)
      .slice(0, MAX_CONCATENATE_SCHEMES);
  } catch (error) {
    return [];
  }
}

function persistConcatenateSchemes(schemes) {
  try {
    localStorage.setItem(CONCATENATE_SCHEMES_STORAGE_KEY, JSON.stringify(schemes.slice(0, MAX_CONCATENATE_SCHEMES)));
  } catch (error) {
    // localStorage can be unavailable in private or restricted contexts.
  }
}

function buildConcatenateSchemeFromSelection({ name, items }) {
  const outputName = String(name || "").trim() || "用户问题";
  const scheme = {
    name: outputName,
    outputName,
    items: items.map((item) => ({
      sourceName: state.headers[item.columnIndex] || `Column ${item.columnIndex + 1}`,
      alias: String(item.alias || "").trim() || state.headers[item.columnIndex] || `Column ${item.columnIndex + 1}`,
    })),
    updatedAt: Date.now(),
  };
  scheme.signature = getConcatenateSchemeSignature(scheme);
  return scheme;
}

function saveConcatenateScheme({ name, items }) {
  if (!items?.length) return;
  const scheme = buildConcatenateSchemeFromSelection({ name, items });
  const schemes = [scheme, ...loadConcatenateSchemes().filter((item) => item.signature !== scheme.signature)]
    .slice(0, MAX_CONCATENATE_SCHEMES);
  state.concatenateSchemes = schemes;
  persistConcatenateSchemes(schemes);
  if (els.concatenateColumnPopover.classList.contains("open")) renderConcatenateSchemeOptions();
}

function renderConcatenateSchemeOptions() {
  els.concatenateSchemeSelect.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = state.concatenateSchemes.length ? "选择已保存方案" : "暂无可复用方案";
  els.concatenateSchemeSelect.appendChild(placeholder);
  state.concatenateSchemes.forEach((scheme) => {
    const option = document.createElement("option");
    option.value = scheme.signature;
    option.textContent = getConcatenateSchemeLabel(scheme);
    els.concatenateSchemeSelect.appendChild(option);
  });
  els.concatenateSchemeSelect.disabled = !state.concatenateSchemes.length;
  els.applyConcatenateSchemeButton.disabled = !state.concatenateSchemes.length;
}

function applyConcatenateScheme() {
  const signature = els.concatenateSchemeSelect.value;
  const scheme = state.concatenateSchemes.find((item) => item.signature === signature);
  if (!scheme) return;
  els.concatenateColumnNameInput.value = scheme.outputName || scheme.name || "用户问题";
  state.concatenateColumnItems = scheme.items.map((item) => {
    const sourceName = String(item.sourceName || "").trim();
    const matches = state.headers
      .map((header, headerIndex) => ({ header, headerIndex }))
      .filter(({ header }) => header === sourceName);
    return {
      columnIndex: matches[0]?.headerIndex ?? 0,
      manualName: matches.length === 1 ? "" : sourceName,
      alias: String(item.alias || "").trim() || sourceName,
    };
  });
  if (!state.concatenateColumnItems.length) state.concatenateColumnItems = [createDefaultConcatenateItem(0)];
  renderConcatenateRows();
  const resolved = resolveConcatenateItems(state.concatenateColumnItems);
  setConcatenateValidation(resolved.errors);
}

function createDefaultConcatenateItem(columnIndex = 0) {
  const index = Math.max(0, Math.min(Number(columnIndex) || 0, Math.max(0, state.headers.length - 1)));
  return {
    columnIndex: index,
    manualName: "",
    alias: state.headers[index] || `Column ${index + 1}`,
  };
}

function setConcatenateValidation(errors = []) {
  els.concatenateValidationStatus.textContent = errors.join("\n");
}

function resolveConcatenateItems(items) {
  const errors = [];
  const resolved = [];
  items.forEach((item, index) => {
    const rowNumber = index + 1;
    const manualName = String(item.manualName || "").trim();
    let columnIndex = Number(item.columnIndex);
    if (manualName) {
      const matches = state.headers
        .map((header, headerIndex) => ({ header, headerIndex }))
        .filter(({ header }) => header === manualName);
      if (!matches.length) {
        errors.push(`第 ${rowNumber} 行：未找到列名「${manualName}」`);
        return;
      }
      if (matches.length > 1) {
        errors.push(`第 ${rowNumber} 行：列名「${manualName}」重复，请用下拉框精确选择`);
        return;
      }
      columnIndex = matches[0].headerIndex;
    }
    if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= state.headers.length) {
      errors.push(`第 ${rowNumber} 行：请选择有效列`);
      return;
    }
    resolved.push({
      columnIndex,
      alias: String(item.alias || "").trim() || state.headers[columnIndex] || `Column ${columnIndex + 1}`,
    });
  });
  if (!resolved.length && !errors.length) errors.push("请至少添加一个拼接项");
  return { items: resolved, errors };
}

function refreshColumnDependentViews() {
  updateSearchColumns();
  renderColumnPopover();
  renderColumnOverview();
  updateFileStats();
  renderGrid();
  renderDetail();
  if (els.concatenateColumnPopover.classList.contains("open")) renderConcatenateRows();
}

function updateCopyColumnOptions() {
  els.copyColumnSelect.innerHTML = "";
  state.headers.forEach((header, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = getColumnOptionLabel(index);
    els.copyColumnSelect.appendChild(option);
  });
  els.copyColumnSelect.disabled = els.newColumnModeSelect.value !== "copy" || !state.headers.length;
}

function syncNewColumnMode() {
  updateCopyColumnOptions();
  const isConstant = els.newColumnModeSelect.value === "constant";
  els.constantColumnValueLabel.hidden = !isConstant;
  els.constantColumnValueInput.disabled = !isConstant;
}

function openAddColumnPopover(anchor) {
  if (!state.headers.length) return;
  els.newColumnNameInput.value = getNextColumnName();
  els.newColumnModeSelect.value = "empty";
  els.constantColumnValueInput.value = "";
  syncNewColumnMode();
  const rect = anchor.getBoundingClientRect();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  closeClipboardImportPopover();
  closeConcatenateColumnPopover();
  columnFilterMenu.close();
  closeContextMenu();
  els.addColumnPopover.classList.add("open");
  els.addColumnButton.setAttribute("aria-expanded", "true");
  placeAnchoredPopover(els.addColumnPopover, rect);
  els.newColumnNameInput.focus();
  els.newColumnNameInput.select();
}

function closeAddColumnPopover() {
  els.addColumnPopover.classList.remove("open");
  els.addColumnButton.setAttribute("aria-expanded", "false");
}

function getConcatenateMotionId(item) {
  if (!concatenateMotionIds.has(item)) {
    concatenateMotionId += 1;
    concatenateMotionIds.set(item, `concatenate-${concatenateMotionId}`);
  }
  return concatenateMotionIds.get(item);
}

function captureConcatenateRowRects() {
  const positions = new Map();
  for (const row of els.concatenateRows.querySelectorAll(".concatenate-row")) {
    positions.set(row.dataset.motionId, row.getBoundingClientRect().top);
  }
  return positions;
}

function animateConcatenateRowLayout(previousRects = new Map(), enteringMotionId = "") {
  if (!window.matchMedia(LAYOUT_QUERIES.desktop).matches) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const row of els.concatenateRows.querySelectorAll(".concatenate-row")) {
    const motionId = row.dataset.motionId;
    if (motionId === enteringMotionId) {
      row.classList.add("entering");
      row.getBoundingClientRect();
      requestAnimationFrame(() => row.isConnected && row.classList.remove("entering"));
      continue;
    }
    const previousTop = previousRects.get(motionId);
    if (reduceMotion || !Number.isFinite(previousTop)) continue;
    const delta = previousTop - row.getBoundingClientRect().top;
    if (Math.abs(delta) < 0.5) continue;
    row.style.transition = "none";
    row.style.transform = `translateY(${delta}px)`;
    row.getBoundingClientRect();
    requestAnimationFrame(() => {
      if (!row.isConnected) return;
      row.style.removeProperty("transition");
      row.style.removeProperty("transform");
    });
  }
}

function removeConcatenateRow(index) {
  if (state.concatenateColumnItems.length <= 1) return;
  const item = state.concatenateColumnItems[index];
  const motionId = getConcatenateMotionId(item);
  const row = els.concatenateRows.querySelector(`.concatenate-row[data-motion-id="${motionId}"]`);
  const finish = () => {
    const currentIndex = state.concatenateColumnItems.indexOf(item);
    if (currentIndex < 0) return;
    const previousRects = captureConcatenateRowRects();
    state.concatenateColumnItems.splice(currentIndex, 1);
    setConcatenateValidation();
    renderConcatenateRows({ previousRects });
  };
  if (!row || !window.matchMedia(LAYOUT_QUERIES.desktop).matches) {
    finish();
    return;
  }
  let finished = false;
  let fallbackTimer = 0;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallbackTimer);
    row.removeEventListener("transitionend", handleTransitionEnd);
    finish();
  };
  const handleTransitionEnd = (event) => {
    if (event.propertyName === "opacity") finishOnce();
  };
  row.addEventListener("transitionend", handleTransitionEnd);
  row.classList.add("removing");
  fallbackTimer = window.setTimeout(finishOnce, 180);
}

function renderConcatenateRows(options = {}) {
  if (!state.concatenateColumnItems.length && state.headers.length) {
    state.concatenateColumnItems = [createDefaultConcatenateItem(0)];
  }
  els.concatenateRows.innerHTML = "";
  state.concatenateColumnItems.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "concatenate-row";
    const motionId = getConcatenateMotionId(item);
    row.dataset.motionId = motionId;
    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const fromIndex = state.concatenateDragIndex >= 0 ? state.concatenateDragIndex : Number(event.dataTransfer.getData("text/plain"));
      if (!Number.isInteger(fromIndex) || fromIndex === index) return;
      const previousRects = captureConcatenateRowRects();
      const [moved] = state.concatenateColumnItems.splice(fromIndex, 1);
      state.concatenateColumnItems.splice(index, 0, moved);
      state.concatenateDragIndex = -1;
      renderConcatenateRows({ previousRects });
    });

    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "drag-handle";
    handle.title = "拖拽调整顺序";
    handle.textContent = "↕";
    handle.draggable = true;
    handle.addEventListener("dragstart", (event) => {
      state.concatenateDragIndex = index;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(index));
    });
    handle.addEventListener("dragend", () => {
      state.concatenateDragIndex = -1;
    });

    const select = document.createElement("select");
    select.title = "精确选择列";
    state.headers.forEach((header, columnIndex) => {
      const option = document.createElement("option");
      option.value = String(columnIndex);
      option.textContent = getColumnOptionLabel(columnIndex);
      select.appendChild(option);
    });
    select.value = String(item.columnIndex);
    select.addEventListener("change", () => {
      const previousDefaultAlias = state.headers[item.columnIndex] || "";
      item.columnIndex = Number(select.value);
      if (!item.alias || item.alias === previousDefaultAlias) item.alias = state.headers[item.columnIndex] || "";
      item.manualName = "";
      manualInput.value = "";
      aliasInput.value = item.alias;
      setConcatenateValidation();
    });

    const manualInput = document.createElement("input");
    manualInput.type = "text";
    manualInput.placeholder = "手动输入列名";
    manualInput.value = item.manualName || "";
    manualInput.addEventListener("input", () => {
      item.manualName = manualInput.value;
      const matches = state.headers
        .map((header, headerIndex) => ({ header, headerIndex }))
        .filter(({ header }) => header === manualInput.value.trim());
      if (matches.length === 1) {
        item.columnIndex = matches[0].headerIndex;
        select.value = String(item.columnIndex);
      }
      setConcatenateValidation();
    });

    const aliasInput = document.createElement("input");
    aliasInput.type = "text";
    aliasInput.placeholder = "别名";
    aliasInput.value = item.alias || "";
    aliasInput.addEventListener("input", () => {
      item.alias = aliasInput.value;
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "icon-button danger";
    deleteButton.title = "删除拼接项";
    deleteButton.textContent = "×";
    deleteButton.disabled = state.concatenateColumnItems.length <= 1;
    deleteButton.addEventListener("click", () => {
      removeConcatenateRow(index);
    });

    row.append(handle, select, manualInput, aliasInput, deleteButton);
    els.concatenateRows.appendChild(row);
  });
  animateConcatenateRowLayout(options.previousRects, options.enteringMotionId);
}

let concatenatePopoverResizeObserver;

function positionConcatenateColumnPopover() {
  if (!els.concatenateColumnPopover.classList.contains("open")) return;
  placeAnchoredPopover(els.concatenateColumnPopover, els.concatenateColumnButton.getBoundingClientRect());
}

function openConcatenateColumnPopover() {
  if (!state.headers.length) return;
  state.concatenateSchemes = loadConcatenateSchemes();
  els.concatenateColumnNameInput.value = "用户问题";
  state.concatenateColumnItems = [createDefaultConcatenateItem(0)];
  setConcatenateValidation();
  renderConcatenateSchemeOptions();
  renderConcatenateRows();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  closeClipboardImportPopover();
  closeAddColumnPopover();
  columnFilterMenu.close();
  closeContextMenu();
  els.concatenateColumnPopover.classList.add("open");
  els.concatenateColumnButton.setAttribute("aria-expanded", "true");
  positionConcatenateColumnPopover();
  if (typeof ResizeObserver === "function") {
    concatenatePopoverResizeObserver ??= new ResizeObserver(positionConcatenateColumnPopover);
    concatenatePopoverResizeObserver.observe(els.concatenateColumnPopover);
  }
  els.concatenateColumnNameInput.focus();
  els.concatenateColumnNameInput.select();
}

function closeConcatenateColumnPopover() {
  concatenatePopoverResizeObserver?.disconnect();
  els.concatenateColumnPopover.classList.remove("open");
  els.concatenateColumnButton.setAttribute("aria-expanded", "false");
  setConcatenateValidation();
}

function reindexColumnSet(columns, removedColumnIndex) {
  const next = new Set();
  for (const columnIndex of columns) {
    if (columnIndex < removedColumnIndex) next.add(columnIndex);
    if (columnIndex > removedColumnIndex) next.add(columnIndex - 1);
  }
  return next;
}

function reindexColumnFilters(filters, removedColumnIndex) {
  const next = {};
  for (const [columnKey, filter] of Object.entries(filters)) {
    const columnIndex = Number(columnKey);
    if (columnIndex === removedColumnIndex) continue;
    const nextIndex = columnIndex > removedColumnIndex ? columnIndex - 1 : columnIndex;
    next[String(nextIndex)] = cloneColumnFilter(filter);
  }
  return next;
}

function reindexCellMeta(cellMeta, removedColumnIndex) {
  const next = new Map();
  for (const [key, meta] of cellMeta.entries()) {
    const [rowPart, columnPart] = key.split(":");
    const columnIndex = Number(columnPart);
    if (columnIndex === removedColumnIndex) continue;
    const nextColumnIndex = columnIndex > removedColumnIndex ? columnIndex - 1 : columnIndex;
    next.set(`${rowPart}:${nextColumnIndex}`, meta);
  }
  return next;
}

function reindexColumnOrder(order, removedColumnIndex) {
  return order
    .filter((columnIndex) => columnIndex !== removedColumnIndex)
    .map((columnIndex) => (columnIndex > removedColumnIndex ? columnIndex - 1 : columnIndex));
}

function normalizeSelectionAfterColumnDelete(removedColumnIndex) {
  if (!state.selected) return;
  if (!state.headers.length || !state.rows.length) {
    state.selected = null;
    return;
  }
  const rowIndex = Math.min(state.selected.rowIndex, state.rows.length - 1);
  let columnIndex = state.selected.columnIndex;
  if (columnIndex === removedColumnIndex) columnIndex = Math.min(removedColumnIndex, state.headers.length - 1);
  else if (columnIndex > removedColumnIndex) columnIndex -= 1;
  state.selected = { rowIndex, columnIndex };
  clearSelectionToSelected();
}

// 新列的数据生成完之后的共同收尾：登记列、失效缓存、重算视图。
// 数据怎么生成（主线程逐行写，或交给大文件 Worker 建虚拟列）由调用方负责。
function getInitialColumnWidth(header) {
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.max(DEFAULT_COL_WIDTH, String(header).length * 10 + 36)));
}

function registerAppendedColumn(columnName, definition) {
  const columnIndex = state.headers.length;
  if (isLargeDataMode()) resetLargeColumnCaches();
  state.headers.push(columnName);
  state.originalHeaders.push(columnName);
  state.visibleColumns[columnIndex] = true;
  state.customColumns.set(columnIndex, definition);
  state.columnOrder = state.columnOrder.length
    ? [...state.columnOrder, columnIndex]
    : state.headers.map((_, index) => index);
  state.columnWidths[columnIndex] = getInitialColumnWidth(columnName);
  invalidateColumnValueCache();
  invalidateColumnProfileCache();
  state.cellVersions = new Map();
  invalidateCellRenderCache();
  state.issues = isLargeDataMode()
    ? { ...state.issues, duplicateColumns: detectDuplicateHeaderIssues(state.headers) }
    : analyzeRows(state.headers, state.rows);
  state.selected = state.rows.length ? { rowIndex: 0, columnIndex } : null;
  clearSelectionToSelected();
  if (!isLargeDataMode()) seedQueryWorker();
  recomputeView();
  refreshColumnDependentViews();
}

async function addDerivedColumn({ name, mode, sourceColumnIndex, constantValue }) {
  if (!state.headers.length) return;
  const columnIndex = state.headers.length;
  const columnName = String(name || "").trim() || getNextColumnName();
  const source = Number(sourceColumnIndex);
  const shouldCopy = mode === "copy" && Number.isInteger(source) && source >= 0 && source < columnIndex;
  const definition = {
    type: "add-derived",
    mode,
    sourceColumnIndex: shouldCopy ? source : -1,
    constantValue,
  };
  if (isLargeDataMode()) {
    els.leftStatus.textContent = `正在生成列：${columnName}`;
    const applied = await runLargeDataMutation("transform-columns", { operation: {
      ...definition,
      columnIndex,
      headers: [...state.headers, columnName],
    } });
    if (!applied) return;
  } else {
    state.rows.forEach((row, rowIndex) => {
      row[columnIndex] = evaluateCustomColumn(definition, rowIndex, (index) => row[index]);
    });

    if (shouldCopy && state.cellMeta?.size) {
      const nextMeta = new Map(state.cellMeta);
      for (let rowIndex = 0; rowIndex < state.rows.length; rowIndex += 1) {
        const meta = nextMeta.get(`${rowIndex}:${source}`);
        if (meta) nextMeta.set(`${rowIndex}:${columnIndex}`, { ...meta });
      }
      state.cellMeta = nextMeta;
    }
  }
  registerAppendedColumn(columnName, definition);
  closeAddColumnPopover();
  els.leftStatus.textContent = `已添加列：${columnName}`;
}

async function addConcatenatedColumn({ name, items }) {
  if (!state.headers.length || !items.length) return;
  const columnIndex = state.headers.length;
  const columnName = String(name || "").trim() || "用户问题";
  const definition = { type: "add-concatenated", items };
  if (isLargeDataMode()) {
    els.leftStatus.textContent = `正在生成拼接列：${columnName}`;
    const applied = await runLargeDataMutation("transform-columns", { operation: {
      ...definition,
      columnIndex,
      headers: [...state.headers, columnName],
    } });
    if (!applied) return;
  } else {
    state.rows.forEach((row, rowIndex) => {
      row[columnIndex] = evaluateCustomColumn(definition, rowIndex, (index) => row[index]);
    });
  }
  saveConcatenateScheme({ name: columnName, items });
  registerAppendedColumn(columnName, definition);
  closeConcatenateColumnPopover();
  els.leftStatus.textContent = `已生成拼接列：${columnName}`;
}

function renameColumn(columnIndex, name) {
  if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= state.headers.length) return;
  const nextName = String(name || "").trim() || `Column ${columnIndex + 1}`;
  state.headers[columnIndex] = nextName;
  state.issues = {
    ...state.issues,
    duplicateColumns: detectDuplicateHeaderIssues(state.headers),
  };
  columnFilterMenu.refreshColumnName(columnIndex);
  refreshColumnDependentViews();
  columnFilterMenu.refresh();
  els.leftStatus.textContent = `已重命名列：${nextName}`;
}

function restoreColumnName(columnIndex) {
  if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= state.headers.length) return;
  renameColumn(columnIndex, state.originalHeaders[columnIndex] || `Column ${columnIndex + 1}`);
}

async function deleteCustomColumn(columnIndex) {
  if (!isCustomColumn(columnIndex)) return;
  const removedName = state.headers[columnIndex] || `Column ${columnIndex + 1}`;
  const [dependentIndex] = getDependentCustomColumns(state.customColumns, [columnIndex]);
  if (dependentIndex !== undefined) {
    els.leftStatus.textContent = `无法删除「${removedName}」：派生列「${state.headers[dependentIndex]}」仍在使用它`;
    showToast(els.leftStatus.textContent, { tone: "error" });
    return;
  }
  if (isLargeDataMode()) {
    els.leftStatus.textContent = `正在删除列：${removedName}`;
    const applied = await runLargeDataMutation("transform-columns", { operation: {
      type: "delete-column",
      columnIndex,
      headers: state.headers.filter((_, index) => index !== columnIndex),
    } });
    if (!applied) return;
    resetLargeColumnCaches(columnIndex);
  }
  state.headers.splice(columnIndex, 1);
  state.originalHeaders.splice(columnIndex, 1);
  if (!isLargeDataMode()) state.rows.forEach((row) => row.splice(columnIndex, 1));
  state.visibleColumns.splice(columnIndex, 1);
  state.columnWidths.splice(columnIndex, 1);
  state.columnOrder = reindexColumnOrder(state.columnOrder, columnIndex);
  state.columnFilters = reindexColumnFilters(state.columnFilters, columnIndex);
  state.duplicateFilters = reindexColumnSet(state.duplicateFilters, columnIndex);
  state.customColumns = reindexCustomColumns(state.customColumns, columnIndex);
  state.cellMeta = reindexCellMeta(state.cellMeta, columnIndex);
  state.editedCells = reindexCellKeyMap(state.editedCells, columnIndex);
  state.manualHighlights = reindexCellKeyMap(state.manualHighlights, columnIndex);
  state.undoStack = reindexEditHistory(state.undoStack, columnIndex);
  state.redoStack = reindexEditHistory(state.redoStack, columnIndex);
  invalidateColumnValueCache();
  invalidateColumnProfileCache();
  state.cellVersions = new Map();
  invalidateCellRenderCache();
  if (state.sort.column === columnIndex) state.sort = { column: -1, direction: "none" };
  else if (state.sort.column > columnIndex) state.sort.column -= 1;
  normalizeSelectionAfterColumnDelete(columnIndex);
  if (state.profileColumnIndex === columnIndex) {
    state.detailMode = "cell";
    state.profileColumnIndex = state.selected?.columnIndex ?? -1;
  } else if (state.profileColumnIndex > columnIndex) {
    state.profileColumnIndex -= 1;
  }
  state.issues = isLargeDataMode()
    ? { ...state.issues, duplicateColumns: detectDuplicateHeaderIssues(state.headers) }
    : analyzeRows(state.headers, state.rows);
  columnFilterMenu.close();
  updateSearchColumns();
  renderColumnPopover();
  renderColumnOverview();
  updateFileStats();
  if (isLargeDataMode()) recomputeView();
  else seedQueryWorker();
  renderDetail();
  els.leftStatus.textContent = `已删除自定义列：${removedName}`;
}
