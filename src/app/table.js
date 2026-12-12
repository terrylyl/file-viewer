let workspaceRevealTimer = 0;

function finishWorkspaceReveal() {
  if (workspaceRevealTimer) window.clearTimeout(workspaceRevealTimer);
  workspaceRevealTimer = 0;
  els.appRoot.classList.remove("workspace-revealing", "workspace-reveal-active");
  els.emptyState.style.display = state.rows.length ? "none" : "grid";
}

function beginWorkspaceReveal() {
  if (workspaceRevealTimer) window.clearTimeout(workspaceRevealTimer);
  workspaceRevealTimer = 0;
  els.appRoot.classList.remove("workspace-reveal-active");
  els.appRoot.classList.add("workspace-revealing");
  els.emptyState.style.display = "grid";
}

function activateWorkspaceReveal() {
  if (els.appRoot.classList.contains("workspace-reveal-active")) return;
  requestAnimationFrame(() => {
    if (!els.appRoot.classList.contains("workspace-revealing")) return;
    els.appRoot.classList.add("workspace-reveal-active");
    workspaceRevealTimer = window.setTimeout(finishWorkspaceReveal, 240);
  });
}

function appendHighlightedText(parent, text, query) {
  const value = text == null ? "" : String(text);
  if (!query) {
    parent.appendChild(document.createTextNode(value));
    return;
  }
  const caseSensitive = els.caseSensitiveInput.checked;
  const haystack = normalizeForSearch(value, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  if (!needle) {
    parent.appendChild(document.createTextNode(value));
    return;
  }
  let offset = 0;
  let found = haystack.indexOf(needle, offset);
  while (found >= 0) {
    if (found > offset) parent.appendChild(document.createTextNode(value.slice(offset, found)));
    const mark = document.createElement("mark");
    mark.textContent = value.slice(found, found + needle.length);
    parent.appendChild(mark);
    offset = found + needle.length;
    found = haystack.indexOf(needle, offset);
  }
  if (offset < value.length) parent.appendChild(document.createTextNode(value.slice(offset)));
}

function appendHighlighted(parent, text, query) {
  parent.textContent = "";
  appendHighlightedText(parent, text, query);
}

function normalizeLinkHref(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  let href = text;
  if (/^www\./i.test(href)) href = `https://${href}`;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(href)) href = `mailto:${href}`;
  try {
    const url = new URL(href);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : "";
  } catch (error) {
    return "";
  }
}

function detectCellLinks(text) {
  const value = text == null ? "" : String(text);
  const linkPattern = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;
  const segments = [];
  let offset = 0;
  let match;
  while ((match = linkPattern.exec(value)) !== null) {
    const raw = match[0];
    const trailing = raw.match(/[.,;:!?)]*$/)?.[0] || "";
    const linkText = trailing ? raw.slice(0, -trailing.length) : raw;
    const href = normalizeLinkHref(linkText);
    if (!href) continue;
    if (match.index > offset) segments.push({ text: value.slice(offset, match.index) });
    segments.push({ text: linkText, href });
    if (trailing) segments.push({ text: trailing });
    offset = match.index + raw.length;
  }
  if (offset < value.length) segments.push({ text: value.slice(offset) });
  return segments.some((segment) => segment.href) ? segments : [];
}

function appendLinkedText(parent, text, query, forcedHref = "") {
  const value = text == null ? "" : String(text);
  const href = normalizeLinkHref(forcedHref);
  const segments = href ? [{ text: value, href }] : detectCellLinks(value);
  if (!segments.length) {
    appendHighlighted(parent, value, query);
    return;
  }
  parent.textContent = "";
  for (const segment of segments) {
    if (!segment.href) {
      appendHighlightedText(parent, segment.text, query);
      continue;
    }
    const anchor = document.createElement("a");
    anchor.href = segment.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.title = segment.href;
    appendHighlightedText(anchor, segment.text, query);
    parent.appendChild(anchor);
  }
}

function getVisibleColumnIndexes() {
  const order = state.columnOrder.length ? state.columnOrder : state.headers.map((_, index) => index);
  return order
    .filter((index) => state.visibleColumns[index]);
}

function getCurrentRowHeight() {
  return state.wrapCells ? WRAP_ROW_HEIGHT : ROW_HEIGHT;
}

function getCurrentHeaderHeight() {
  return window.matchMedia(LAYOUT_QUERIES.narrow).matches ? 44 : HEADER_HEIGHT;
}

function getTotalWidth() {
  return (
    ROW_NUMBER_WIDTH +
    getVisibleColumnIndexes().reduce((sum, col) => sum + (state.columnWidths[col] || DEFAULT_COL_WIDTH), 0)
  );
}

function summarize(value) {
  const text = value == null ? "" : String(value);
  if (text.length <= CELL_PREVIEW_LIMIT) return { text, isLong: false };
  return {
    text: `文本过长，已截断显示，点击查看全文 · ${text.slice(0, CELL_PREVIEW_LIMIT)}`,
    isLong: true,
  };
}

function isDuplicateColumn(columnIndex) {
  return (state.issues.duplicateColumns || []).some((issue) => {
    if (Array.isArray(issue.columnIndexes)) return issue.columnIndexes.includes(columnIndex);
    return issue.columnIndex === columnIndex;
  });
}

function isCustomColumn(columnIndex) {
  return state.customColumns.has(columnIndex);
}

function invalidateCellRenderCache(rowIndex = null, columnIndex = null) {
  if (rowIndex == null || columnIndex == null) {
    state.cellRenderCache.clear();
    return;
  }
  const prefix = `${getCellKey(rowIndex, columnIndex)}|`;
  for (const key of state.cellRenderCache.keys()) {
    if (key.startsWith(prefix)) state.cellRenderCache.delete(key);
  }
}

function getCellMetaCacheKey(meta) {
  if (!meta) return "none";
  return [
    meta.backgroundColor || "",
    meta.color || "",
    meta.link || "",
    meta.html ? `${meta.html.length}:${meta.html.slice(0, 48)}` : "",
  ].join("|");
}

function getCellRenderCacheKey(rowIndex, columnIndex, value, query, meta, options = {}) {
  return [
    getCellKey(rowIndex, columnIndex),
    getCellVersion(rowIndex, columnIndex),
    options.wrap ? "wrap" : "clip",
    options.allowHtml ? "html" : "text",
    els.caseSensitiveInput.checked ? "case" : "nocase",
    String(query || ""),
    getCellMetaCacheKey(meta),
    String(value == null ? "" : value).length,
  ].join("|");
}

function appendCachedCellRender(container, cacheKey, meta) {
  const cached = state.cellRenderCache.get(cacheKey);
  if (!cached) return false;
  state.cellRenderCache.delete(cacheKey);
  state.cellRenderCache.set(cacheKey, cached);
  container.innerHTML = "";
  applyCellMetaStyle(container, meta);
  for (const node of cached.nodes) container.appendChild(node.cloneNode(true));
  return true;
}

function rememberCellRender(cacheKey, container) {
  if (!cacheKey) return;
  const nodes = [...container.childNodes].map((node) => node.cloneNode(true));
  state.cellRenderCache.set(cacheKey, { nodes });
  while (state.cellRenderCache.size > MAX_CELL_RENDER_CACHE) {
    const oldestKey = state.cellRenderCache.keys().next().value;
    state.cellRenderCache.delete(oldestKey);
  }
}

function getManualHighlight(rowIndex, columnIndex) {
  return state.manualHighlights.get(getCellKey(rowIndex, columnIndex)) || "";
}

function getManualHighlightClass(rowIndex, columnIndex) {
  const color = getManualHighlight(rowIndex, columnIndex);
  return color ? `manual-highlight-${color}` : "";
}

function applyCellMetaStyle(element, meta) {
  element.style.removeProperty("background-color");
  element.style.removeProperty("color");
  if (!meta) return;
  if (meta.backgroundColor) element.style.backgroundColor = meta.backgroundColor;
  if (meta.color) element.style.color = meta.color;
}

function sanitizeStyleAttribute(value) {
  const allowed = new Set(["color", "background-color", "font-weight", "font-style", "text-decoration"]);
  return String(value || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const splitAt = part.indexOf(":");
      if (splitAt < 0) return "";
      const name = part.slice(0, splitAt).trim().toLowerCase();
      const rawValue = part.slice(splitAt + 1).trim();
      if (!allowed.has(name)) return "";
      if (/url\s*\(|@import|expression\s*\(|javascript:/i.test(rawValue)) return "";
      return `${name}: ${rawValue}`;
    })
    .filter(Boolean)
    .join("; ");
}

function appendSanitizedExcelHtml(parent, html) {
  const allowedTags = new Set(["span", "b", "strong", "i", "em", "u", "s", "sub", "sup", "br"]);
  const template = document.createElement("template");
  template.innerHTML = String(html || "");

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || "");
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();

    const sourceTag = node.tagName.toLowerCase();
    if (sourceTag === "br") return document.createElement("br");
    const targetTag = sourceTag === "font" ? "span" : sourceTag;
    const fragment = document.createDocumentFragment();
    if (!allowedTags.has(targetTag)) {
      for (const child of node.childNodes) fragment.appendChild(cleanNode(child));
      return fragment;
    }

    const element = document.createElement(targetTag);
    const style = sanitizeStyleAttribute(node.getAttribute("style"));
    if (style) element.setAttribute("style", style);
    if (sourceTag === "font") {
      const color = node.getAttribute("color");
      if (color && !/url\s*\(|expression\s*\(|javascript:/i.test(color)) element.style.color = color;
    }
    for (const child of node.childNodes) element.appendChild(cleanNode(child));
    return element;
  };

  for (const child of template.content.childNodes) parent.appendChild(cleanNode(child));
}

function renderCellDisplayContent(container, value, query, meta, options = {}) {
  if (options.cacheKey && appendCachedCellRender(container, options.cacheKey, meta)) return;
  container.innerHTML = "";
  const text = value == null ? "" : String(value);
  applyCellMetaStyle(container, meta);
  const hasInlineLink = Boolean(meta?.link) || detectCellLinks(text).length > 0;
  if (meta?.html && options.allowHtml && !query && !hasInlineLink) {
    appendSanitizedExcelHtml(container, meta.html);
    rememberCellRender(options.cacheKey, container);
    return;
  }
  appendLinkedText(container, text, query, meta?.link || "");
  rememberCellRender(options.cacheKey, container);
}

function isMatchedRow(rowIndex) {
  if (!isLargeDataMode()) return state.matchedRows.has(rowIndex);
  const matches = state.matchedRows;
  let start = 0;
  let end = matches.length - 1;
  while (start <= end) {
    const middle = Math.floor((start + end) / 2);
    if (matches[middle] === rowIndex) return true;
    if (matches[middle] < rowIndex) start = middle + 1;
    else end = middle - 1;
  }
  return false;
}

function getVisibleColumnPosition(columnIndex) {
  return getVisibleColumnIndexes().indexOf(columnIndex);
}

function getFirstVisibleCell() {
  const columns = getVisibleColumnIndexes();
  if (!visibleRows.length || !columns.length) return null;
  return { rowIndex: visibleRows.at(0), columnIndex: columns[0] };
}

function getSelectionEndpoints(range = state.selectionRange) {
  if (!range) return null;
  const columns = getVisibleColumnIndexes();
  if (!visibleRows.length || !columns.length) return null;
  if (range.type === "all") {
    return {
      startRowPosition: 0,
      endRowPosition: visibleRows.length - 1,
      startColumnPosition: 0,
      endColumnPosition: columns.length - 1,
    };
  }
  const anchorRowPosition = range.anchorRowIndex == null ? 0 : visibleRows.positionOf(range.anchorRowIndex);
  const focusRowPosition = range.focusRowIndex == null ? visibleRows.length - 1 : visibleRows.positionOf(range.focusRowIndex);
  const anchorColumnPosition = range.anchorColumnIndex == null ? 0 : getVisibleColumnPosition(range.anchorColumnIndex);
  const focusColumnPosition = range.focusColumnIndex == null ? columns.length - 1 : getVisibleColumnPosition(range.focusColumnIndex);
  const rowA = range.type === "columns" ? 0 : anchorRowPosition;
  const rowB = range.type === "columns" ? visibleRows.length - 1 : focusRowPosition;
  const colA = range.type === "rows" ? 0 : anchorColumnPosition;
  const colB = range.type === "rows" ? columns.length - 1 : focusColumnPosition;
  if (rowA < 0 || rowB < 0 || colA < 0 || colB < 0) return null;
  return {
    startRowPosition: Math.min(rowA, rowB),
    endRowPosition: Math.max(rowA, rowB),
    startColumnPosition: Math.min(colA, colB),
    endColumnPosition: Math.max(colA, colB),
  };
}

// 渲染循环里 endpoints 与 rowPosition/columnPosition 都是已知的，务必传进来：
// 否则每个 cell 都会重算一次选区端点，大文件模式下退化成 O(可见 cell 数 × 视图行数)。
function isCellInSelection(rowIndex, columnIndex, endpoints = getSelectionEndpoints(), knownRowPosition = null, knownColumnPosition = null) {
  if (!endpoints) return false;
  const rowPosition = knownRowPosition == null ? visibleRows.positionOf(rowIndex) : knownRowPosition;
  const columnPosition = knownColumnPosition == null ? getVisibleColumnPosition(columnIndex) : knownColumnPosition;
  return (
    rowPosition >= endpoints.startRowPosition &&
    rowPosition <= endpoints.endRowPosition &&
    columnPosition >= endpoints.startColumnPosition &&
    columnPosition <= endpoints.endColumnPosition
  );
}

function isRowInSelection(rowIndex, endpoints = getSelectionEndpoints(), knownRowPosition = null) {
  if (!endpoints) return false;
  const rowPosition = knownRowPosition == null ? visibleRows.positionOf(rowIndex) : knownRowPosition;
  return rowPosition >= endpoints.startRowPosition && rowPosition <= endpoints.endRowPosition;
}

function isColumnInSelection(columnIndex) {
  const endpoints = getSelectionEndpoints();
  if (!endpoints) return false;
  const columnPosition = getVisibleColumnPosition(columnIndex);
  return columnPosition >= endpoints.startColumnPosition && columnPosition <= endpoints.endColumnPosition;
}

function setFocusedCell(rowIndex, columnIndex) {
  if (
    state.cellEdit &&
    (state.cellEdit.rowIndex !== rowIndex || state.cellEdit.columnIndex !== columnIndex)
  ) {
    if (hasPendingCellEditChange()) {
      els.leftStatus.textContent = "当前单元格正在编辑，请先保存或取消";
      return false;
    }
    state.cellEdit = null;
  }
  state.selected = { rowIndex, columnIndex };
  if (state.detailMode === "profile") state.profileColumnIndex = columnIndex;
  state.detailVisibleChars = DETAIL_CHUNK;
  state.detailVisibleStart = 0;
  return true;
}

function setSelection(range, focusCell = null) {
  if (focusCell && !setFocusedCell(focusCell.rowIndex, focusCell.columnIndex)) return false;
  else if (!state.selected) {
    const first = getFirstVisibleCell();
    if (first && !setFocusedCell(first.rowIndex, first.columnIndex)) return false;
  }
  state.selectionRange = range;
  return true;
}

function selectCellRange(anchorRowIndex, anchorColumnIndex, focusRowIndex, focusColumnIndex, options = {}) {
  const focusCell = { rowIndex: focusRowIndex, columnIndex: focusColumnIndex };
  if (!setSelection(
    { type: "range", anchorRowIndex, anchorColumnIndex, focusRowIndex, focusColumnIndex },
    focusCell,
  )) return false;
  if (!options.preserveAnchor) state.selectionAnchor = { rowIndex: anchorRowIndex, columnIndex: anchorColumnIndex };
  if (!options.silent) {
    ensureCellVisible(focusRowIndex, focusColumnIndex);
    renderGrid();
    renderDetail();
  }
  return true;
}

function selectRowRange(anchorRowIndex, focusRowIndex, options = {}) {
  const columnIndex = state.selected?.columnIndex ?? getVisibleColumnIndexes()[0] ?? 0;
  if (!setSelection(
    { type: "rows", anchorRowIndex, anchorColumnIndex: columnIndex, focusRowIndex, focusColumnIndex: columnIndex },
    { rowIndex: focusRowIndex, columnIndex },
  )) return false;
  if (!options.preserveAnchor) state.selectionAnchor = { rowIndex: anchorRowIndex, columnIndex };
  if (!options.silent) {
    ensureCellVisible(focusRowIndex, columnIndex);
    renderGrid();
    renderDetail();
  }
  return true;
}

function selectColumnRange(anchorColumnIndex, focusColumnIndex, options = {}) {
  const rowIndex = state.selected?.rowIndex ?? visibleRows.at(0) ?? 0;
  if (!setSelection(
    { type: "columns", anchorRowIndex: rowIndex, anchorColumnIndex, focusRowIndex: rowIndex, focusColumnIndex },
    { rowIndex, columnIndex: focusColumnIndex },
  )) return false;
  if (!options.preserveAnchor) state.selectionAnchor = { rowIndex, columnIndex: anchorColumnIndex };
  if (!options.silent) {
    ensureCellVisible(rowIndex, focusColumnIndex);
    renderGrid();
    renderDetail();
  }
  return true;
}

function selectAllVisibleCells() {
  const first = getFirstVisibleCell();
  if (!first) return;
  const columns = getVisibleColumnIndexes();
  const last = { rowIndex: visibleRows.at(visibleRows.length - 1), columnIndex: columns[columns.length - 1] };
  if (!setSelection(
    { type: "all", anchorRowIndex: first.rowIndex, anchorColumnIndex: first.columnIndex, focusRowIndex: last.rowIndex, focusColumnIndex: last.columnIndex },
    first,
  )) return false;
  state.selectionAnchor = first;
  renderGrid();
  renderDetail();
  return true;
}

function clearSelectionToSelected() {
  if (!state.selected) {
    state.selectionAnchor = null;
    state.selectionRange = null;
    return;
  }
  state.selectionAnchor = { ...state.selected };
  state.selectionRange = {
    type: "range",
    anchorRowIndex: state.selected.rowIndex,
    anchorColumnIndex: state.selected.columnIndex,
    focusRowIndex: state.selected.rowIndex,
    focusColumnIndex: state.selected.columnIndex,
  };
}

function normalizeSelectionForCurrentView() {
  const columns = getVisibleColumnIndexes();
  const first = getFirstVisibleCell();
  if (!first) {
    state.selected = null;
    clearSelectionToSelected();
    return;
  }
  if (
    !state.selected ||
    visibleRows.positionOf(state.selected.rowIndex) < 0 ||
    !columns.includes(state.selected.columnIndex)
  ) {
    state.selected = first;
    clearSelectionToSelected();
    return;
  }
  if (!getSelectionEndpoints()) clearSelectionToSelected();
}

function ensureCellVisible(rowIndex, columnIndex) {
  const rowPosition = visibleRows.positionOf(rowIndex);
  const visibleColumns = getVisibleColumnIndexes();
  const columnPosition = visibleColumns.indexOf(columnIndex);
  if (rowPosition < 0 || columnPosition < 0) return;
  const rowHeight = getCurrentRowHeight();
  const rowTop = getCurrentHeaderHeight() + rowPosition * rowHeight;
  const rowBottom = rowTop + rowHeight;
  const viewportTop = els.gridViewport.scrollTop;
  const viewportBottom = viewportTop + els.gridViewport.clientHeight;
  if (rowTop < viewportTop) els.gridViewport.scrollTop = rowTop;
  else if (rowBottom > viewportBottom) els.gridViewport.scrollTop = rowBottom - els.gridViewport.clientHeight;

  let columnLeft = ROW_NUMBER_WIDTH;
  for (let index = 0; index < columnPosition; index += 1) {
    columnLeft += state.columnWidths[visibleColumns[index]] || DEFAULT_COL_WIDTH;
  }
  const columnRight = columnLeft + (state.columnWidths[columnIndex] || DEFAULT_COL_WIDTH);
  const viewportLeft = els.gridViewport.scrollLeft;
  const viewportRight = viewportLeft + els.gridViewport.clientWidth;
  if (columnLeft < viewportLeft + ROW_NUMBER_WIDTH) els.gridViewport.scrollLeft = Math.max(0, columnLeft - ROW_NUMBER_WIDTH);
  else if (columnRight > viewportRight) els.gridViewport.scrollLeft = columnRight - els.gridViewport.clientWidth;
}

function moveSelectionByKeyboard(event) {
  const deltas = {
    ArrowUp: [-1, 0],
    ArrowDown: [1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
  };
  const delta = deltas[event.key];
  if (!delta) return false;
  const columns = getVisibleColumnIndexes();
  if (!visibleRows.length || !columns.length) return true;
  const current = state.selected || getFirstVisibleCell();
  let rowPosition = visibleRows.positionOf(current.rowIndex);
  let columnPosition = columns.indexOf(current.columnIndex);
  if (rowPosition < 0) rowPosition = 0;
  if (columnPosition < 0) columnPosition = 0;
  rowPosition = Math.max(0, Math.min(visibleRows.length - 1, rowPosition + delta[0]));
  columnPosition = Math.max(0, Math.min(columns.length - 1, columnPosition + delta[1]));
  const next = { rowIndex: visibleRows.at(rowPosition), columnIndex: columns[columnPosition] };
  if (event.shiftKey) {
    const anchor = state.selectionAnchor || current || next;
    selectCellRange(anchor.rowIndex, anchor.columnIndex, next.rowIndex, next.columnIndex, { preserveAnchor: true });
  } else {
    selectCell(next.rowIndex, next.columnIndex);
  }
  return true;
}

function handleGridKeyDown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    selectAllVisibleCells();
    return;
  }
  if (moveSelectionByKeyboard(event)) event.preventDefault();
}

function isEditableShortcutTarget(target) {
  if (!(target instanceof Element)) return false;
  const tagName = target.tagName.toLowerCase();
  return tagName === "input" || tagName === "textarea" || tagName === "select" || target.isContentEditable;
}

function handleCopyShortcut(event) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return;
  if (isEditableShortcutTarget(event.target)) return;
  if (!state.selected) return;
  event.preventDefault();
  copySelection();
}

function handleUndoShortcut(event) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
  if (isEditableShortcutTarget(event.target)) return;
  if (event.shiftKey) {
    if (!state.redoStack.length) return;
    event.preventDefault();
    redoLastAction();
    return;
  }
  if (!state.undoStack.length) return;
  event.preventDefault();
  undoLastAction();
}

function handlePasteIntoCustomColumns(event) {
  if (isEditableShortcutTarget(event.target)) return;
  const text = event.clipboardData?.getData("text/plain") || "";
  if (!text) return;
  if (pasteClipboardTextIntoSelection(text)) event.preventDefault();
}

function startSelectionDrag(type, anchorRowIndex, anchorColumnIndex, event) {
  if (event.button !== 0) return;
  event.preventDefault();
  if (
    state.cellEdit &&
    (state.cellEdit.rowIndex !== anchorRowIndex || state.cellEdit.columnIndex !== anchorColumnIndex) &&
    hasPendingCellEditChange()
  ) {
    els.leftStatus.textContent = "当前单元格正在编辑，请先保存或取消";
    return;
  }
  els.gridViewport.focus();
  state.selectionDrag = { type, anchorRowIndex, anchorColumnIndex };
  updateSelectionDrag(type, anchorRowIndex, anchorColumnIndex);
}

function updateSelectionDrag(type, rowIndex, columnIndex) {
  if (!state.selectionDrag) return;
  const drag = state.selectionDrag;
  if (type === "row" || drag.type === "row") {
    selectRowRange(drag.anchorRowIndex, rowIndex, { preserveAnchor: true });
  } else if (type === "column" || drag.type === "column") {
    selectColumnRange(drag.anchorColumnIndex, columnIndex, { preserveAnchor: true });
  } else {
    selectCellRange(drag.anchorRowIndex, drag.anchorColumnIndex, rowIndex, columnIndex, { preserveAnchor: true });
  }
}

function stopSelectionDrag() {
  state.selectionDrag = null;
}

function startResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const column = Number(event.currentTarget.dataset.column);
  event.currentTarget.setPointerCapture(event.pointerId);
  state.resize = {
    column,
    startX: event.clientX,
    startWidth: state.columnWidths[column] || DEFAULT_COL_WIDTH,
    pointerId: event.pointerId,
    handle: event.currentTarget,
  };
  document.body.style.cursor = "col-resize";
}

function renderHeader() {
  const visibleColumns = getVisibleColumnIndexes();
  els.headerRow.innerHTML = "";
  els.headerRow.style.width = `${getTotalWidth()}px`;
  els.headerRow.style.height = `${getCurrentHeaderHeight()}px`;

  const rowNumber = document.createElement("div");
  rowNumber.className = `row-number select-all-corner${state.selectionRange?.type === "all" ? " selected-row" : ""}`;
  rowNumber.textContent = "#";
  rowNumber.title = "选择全部可见单元格";
  rowNumber.setAttribute("role", "columnheader");
  rowNumber.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    els.gridViewport.focus();
    selectAllVisibleCells();
  });
  els.headerRow.appendChild(rowNumber);

  for (const col of visibleColumns) {
    const cell = document.createElement("div");
    cell.className = "header-cell";
    cell.setAttribute("role", "columnheader");
    if (isColumnInSelection(col)) cell.classList.add("selected-column");
    const duplicate = isDuplicateColumn(col);
    if (duplicate) cell.classList.add("duplicate-column");
    cell.style.flex = `0 0 ${state.columnWidths[col] || DEFAULT_COL_WIDTH}px`;
    cell.draggable = false;
    cell.dataset.column = String(col);
    cell.addEventListener("mousedown", (event) =>
      startSelectionDrag("column", state.selected?.rowIndex ?? visibleRows.at(0) ?? 0, col, event),
    );
    cell.addEventListener("mouseenter", () =>
      updateSelectionDrag("column", state.selected?.rowIndex ?? visibleRows.at(0) ?? 0, col),
    );

    const button = document.createElement("button");
    button.className = "header-sort-button";
    button.title = state.headers[col];
    button.setAttribute("aria-label", `${state.headers[col]}，选择整列`);
    button.dataset.column = String(col);
    button.draggable = true;
    const title = document.createElement("span");
    title.className = "header-title";
    title.textContent = state.headers[col];
    if (duplicate) {
      const dot = document.createElement("span");
      dot.className = "duplicate-column-dot";
      dot.title = "Duplicate column name";
      button.appendChild(dot);
    }
    const sort = document.createElement("span");
    sort.className = "sort-indicator";
    sort.textContent =
      state.sort.column === col ? (state.sort.direction === "asc" ? "▲" : state.sort.direction === "desc" ? "▼" : "") : "";
    button.append(title, sort);
    button.addEventListener("mousedown", (event) => event.stopPropagation());
    button.addEventListener("click", () => selectColumnRange(col, col));
    button.addEventListener("dragstart", (event) => {
      state.dragColumn = col;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(col));
    });
    button.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    });
    button.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const fromColumn =
        state.dragColumn == null ? Number(event.dataTransfer.getData("text/plain")) : state.dragColumn;
      state.dragColumn = null;
      dragColumn(fromColumn, col);
    });
    button.addEventListener("dragend", () => {
      state.dragColumn = null;
    });

    const filterButton = document.createElement("button");
    filterButton.className = `header-filter-button${hasColumnFilter(col) ? " active" : ""}`;
    filterButton.title = "筛选 / 排序";
    filterButton.setAttribute("aria-label", `${state.headers[col]}：筛选与排序`);
    filterButton.setAttribute("aria-haspopup", "dialog");
    filterButton.setAttribute("aria-expanded", "false");
    filterButton.dataset.column = String(col);
    const filterIcon = document.createElement("span");
    filterIcon.className = "filter-indicator";
    filterIcon.textContent = hasColumnFilter(col) ? "●" : "▾";
    filterButton.appendChild(filterIcon);
    filterButton.addEventListener("mousedown", (event) => event.stopPropagation());
    filterButton.addEventListener("click", (event) => {
      event.stopPropagation();
      columnFilterMenu.open(event.currentTarget, col);
    });

    const handle = document.createElement("span");
    handle.className = "resize-handle";
    handle.dataset.column = String(col);
    handle.addEventListener("pointerdown", startResize);
    cell.append(button, filterButton, handle);
    els.headerRow.appendChild(cell);
  }
}

function renderGrid() {
  state.headerDirty = true;
  queueGridRender();
}

function renderRowsOnly() {
  queueGridRender();
}

function queueGridRender() {
  if (state.renderQueued) return;
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    if (state.headerDirty) {
      renderHeader();
      state.headerDirty = false;
    }
    renderRows();
    const keepEmptyStateForReveal = els.appRoot.classList.contains("workspace-revealing");
    els.emptyState.style.display = state.rows.length && !keepEmptyStateForReveal ? "none" : "grid";
    if (state.rows.length && keepEmptyStateForReveal) activateWorkspaceReveal();
  });
}

function renderRows() {
  const scrollTop = els.gridViewport.scrollTop;
  const viewportHeight = els.gridViewport.clientHeight || 1;
  const rowHeight = getCurrentRowHeight();
  const totalRows = visibleRows.length;
  const headerHeight = getCurrentHeaderHeight();
  const start = Math.max(0, Math.floor(Math.max(0, scrollTop - headerHeight) / rowHeight) - 8);
  const end = Math.min(totalRows, Math.ceil((Math.max(0, scrollTop - headerHeight) + viewportHeight) / rowHeight) + 10);
  const visibleColumns = getVisibleColumnIndexes();
  const totalWidth = getTotalWidth();
  const selectionEndpoints = getSelectionEndpoints();
  const missingRows = [];
  els.gridViewport.setAttribute("aria-rowcount", String(totalRows + 1));
  els.gridViewport.setAttribute("aria-colcount", String(visibleColumns.length + 1));
  els.gridViewport.classList.toggle("wrap-cells", state.wrapCells);
  els.gridCanvas.style.height = `${headerHeight + totalRows * rowHeight}px`;
  els.gridCanvas.style.width = `${totalWidth}px`;
  els.rowLayer.innerHTML = "";

  for (let virtualIndex = start; virtualIndex < end; virtualIndex += 1) {
    const rowIndex = visibleRows.at(virtualIndex);
    const row = getDisplayRow(rowIndex);
    if (!row && isLargeDataMode()) missingRows.push(rowIndex);
    const hit = isMatchedRow(rowIndex);
    const rowEl = document.createElement("div");
    rowEl.className = `data-row${hit ? " hit" : ""}`;
    rowEl.setAttribute("role", "row");
    rowEl.setAttribute("aria-rowindex", String(virtualIndex + 2));
    rowEl.style.top = `${headerHeight + virtualIndex * rowHeight}px`;
    rowEl.style.width = `${totalWidth}px`;
    rowEl.style.height = `${rowHeight}px`;

    const rowNumber = document.createElement("div");
    rowNumber.className = "row-number";
    rowNumber.setAttribute("role", "rowheader");
    if (isRowInSelection(rowIndex, selectionEndpoints, virtualIndex)) rowNumber.classList.add("selected-row");
    rowNumber.textContent = String(rowIndex + 2);
    rowNumber.addEventListener("mousedown", (event) =>
      startSelectionDrag("row", rowIndex, state.selected?.columnIndex ?? visibleColumns[0] ?? 0, event),
    );
    rowNumber.addEventListener("mouseenter", () =>
      updateSelectionDrag("row", rowIndex, state.selected?.columnIndex ?? visibleColumns[0] ?? 0),
    );
    rowEl.appendChild(rowNumber);

    for (const [visibleColumnIndex, col] of visibleColumns.entries()) {
      const value = row?.[col] || "";
      const summary = summarize(value);
      const meta = getCellMeta(rowIndex, col);
      const cell = document.createElement("div");
      cell.className = `cell${summary.isLong && !state.wrapCells ? " long" : ""}`;
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-colindex", String(visibleColumnIndex + 2));
      if (state.editedCells.has(getCellKey(rowIndex, col))) cell.classList.add("edited-cell");
      const manualHighlightClass = getManualHighlightClass(rowIndex, col);
      if (manualHighlightClass) cell.classList.add(manualHighlightClass);
      if (isCellInSelection(rowIndex, col, selectionEndpoints, virtualIndex, visibleColumnIndex)) {
        cell.classList.add("range-selected");
      }
      if (state.selected && state.selected.rowIndex === rowIndex && state.selected.columnIndex === col) {
        cell.classList.add("selected");
      }
      cell.style.flex = `0 0 ${state.columnWidths[col] || DEFAULT_COL_WIDTH}px`;
      cell.title = state.wrapCells ? value.slice(0, 1000) : summary.isLong ? "文本过长，点击查看全文" : value.slice(0, 1000);
      cell.dataset.row = String(rowIndex);
      cell.dataset.column = String(col);
      const displayValue = state.wrapCells ? value : summary.text;
      const renderOptions = {
        allowHtml: !summary.isLong || state.wrapCells,
        wrap: state.wrapCells,
      };
      renderOptions.cacheKey = getCellRenderCacheKey(
        rowIndex,
        col,
        displayValue,
        els.searchInput.value,
        meta,
        renderOptions,
      );
      renderCellDisplayContent(cell, displayValue, els.searchInput.value, meta, renderOptions);
      if (manualHighlightClass) cell.style.removeProperty("background-color");
      cell.addEventListener("mousedown", (event) => {
        if (event.target.closest?.("a")) return;
        startSelectionDrag("cell", rowIndex, col, event);
      });
      cell.addEventListener("mouseenter", () => updateSelectionDrag("cell", rowIndex, col));
      cell.addEventListener("click", () => selectCell(rowIndex, col));
      cell.addEventListener("dblclick", () => openModalForCell(rowIndex, col));
      cell.addEventListener("contextmenu", (event) => openContextMenu(event, rowIndex, col));
      rowEl.appendChild(cell);
    }

    els.rowLayer.appendChild(rowEl);
  }
  if (missingRows.length) prefetchLargePreviews(missingRows);
}

function dragColumn(fromColumn, toColumn) {
  if (!Number.isInteger(fromColumn) || !Number.isInteger(toColumn) || fromColumn === toColumn) return;
  const order = state.columnOrder.length ? [...state.columnOrder] : state.headers.map((_, index) => index);
  const fromIndex = order.indexOf(fromColumn);
  const toIndex = order.indexOf(toColumn);
  if (fromIndex < 0 || toIndex < 0) return;
  order.splice(fromIndex, 1);
  order.splice(toIndex, 0, fromColumn);
  state.columnOrder = order;
  renderColumnPopover();
  renderColumnOverview();
  renderGrid();
}

function prefetchLargePreviews(rowIndices) {
  if (!isLargeDataMode()) return;
  const data = state.largeData;
  requestLargePreviews(rowIndices).then((rows) => {
    if (data !== state.largeData || !rows.length) return;
    renderRowsOnly();
  }).catch((error) => {
    if (data === state.largeData) els.leftStatus.textContent = `读取大文件预览失败：${error.message}`;
  });
}
