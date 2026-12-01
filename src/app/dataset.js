let workspaceRevealTimer = 0;

function beginLoad() {
  state.loadToken += 1;
  if (state.largeLoadWatchdog) window.clearInterval(state.largeLoadWatchdog);
  state.largeLoadWatchdog = 0;
  if (state.loadingWorker) state.loadingWorker.terminate();
  state.loadingWorker = null;
  endLargeDataSession();
  els.cancelLoadButton.hidden = true;
  terminateQueryWorker();
  resetXlsxConversionOffer();
  return state.loadToken;
}

function updateFileStats() {
  els.fileStats.innerHTML = "";
  if (!state.file) return;
  const issueCount =
    state.issues.inconsistentRows.length +
    state.issues.sparseRows.length +
    state.issues.longFields.length +
    (state.issues.duplicateColumns || []).length;
  const stats = [
    state.file.name,
    formatBytes(state.file.size),
    `${state.rows.length.toLocaleString()} 行 × ${state.headers.length.toLocaleString()} 列`,
    state.file.encoding,
    state.file.kind === "CSV" ? delimiterLabel(state.file.delimiter) : state.file.delimiter,
    state.file.sheetCount ? `${state.file.sheetCount} sheets` : "",
    `${state.file.parseMs} ms`,
    `${issueCount.toLocaleString()} 个异常`,
    // 静默丢记录比直接报错更危险：跳过了多少必须常驻显示，状态栏会被后续消息冲掉。
    state.file.skippedElements ? `跳过 ${state.file.skippedElements.toLocaleString()} 项非对象元素` : "",
  ].filter(Boolean);
  if ((state.issues.duplicateColumns || []).length) {
    stats.push(`重复列名 ${(state.issues.duplicateColumns || []).length}`);
  }
  const summary = document.createElement("span");
  summary.className = `file-summary${issueCount ? " warning" : ""}`;
  summary.textContent = stats.join(" · ");
  summary.title = summary.textContent;
  els.fileStats.appendChild(summary);
}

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

function setMobileToolsExpanded(expanded) {
  els.toolbar.classList.toggle("mobile-expanded", expanded);
  els.mobileToolsButton.setAttribute("aria-expanded", String(expanded));
  els.mobileToolsButton.textContent = expanded ? "收起工具" : "工具";
}

function syncAppDataState() {
  const hasData = Boolean(state.headers.length || state.rows.length);
  els.appRoot.classList.toggle("has-data", hasData);
  if (hasData) setMobileToolsExpanded(false);
}

function setDataset(result) {
  const shouldRevealWorkspace =
    !state.headers.length &&
    !state.rows.length &&
    Boolean(result.largeWorker ? result.rowCount : result.rows?.length) &&
    window.matchMedia(LAYOUT_QUERIES.desktop).matches;
  if (shouldRevealWorkspace) beginWorkspaceReveal();
  else finishWorkspaceReveal();
  state.headers = result.headers || [];
  state.originalHeaders = [...state.headers];
  if (result.largeWorker) initializeLargeDataWorker(result.largeWorker, result);
  else {
    state.rows = createChunkedRows(result.rows || []);
    state.rowChunks = state.rows.__chunks;
  }
  state.issues = result.issues || createDatasetIssues();
  state.cellMeta = result.cellMeta instanceof Map
    ? result.cellMeta
    : Array.isArray(result.cellMetaEntries)
      ? new Map(result.cellMetaEntries)
      : new Map();
  state.file = result.file || null;
  state.datasetRecoveryKey = getDatasetRecoveryKey(state.file);
  state.visibleColumns = state.headers.map(() => true);
  state.columnOrder = state.headers.map((_, index) => index);
  state.columnWidths = state.headers.map(getInitialColumnWidth);
  clearAllColumnFilters();
  invalidateColumnValueCache();
  invalidateColumnProfileCache();
  state.customColumns = new Set();
  state.concatenateColumnItems = [];
  state.concatenateDragIndex = -1;
  state.dragColumn = null;
  state.hiddenRows = new Set();
  state.rowWindow = { mode: "all" };
  columnFilterMenu.close();
  state.detailMode = "cell";
  state.profileColumnIndex = -1;
  state.sort = { column: -1, direction: "none" };
  state.selected = state.rows.length && state.headers.length ? { rowIndex: 0, columnIndex: 0 } : null;
  state.cellEdit = null;
  state.editedCells = new Map();
  state.manualHighlights = new Map();
  state.undoStack = [];
  state.redoStack = [];
  state.selectionDrag = null;
  state.cellVersions = new Map();
  state.cellRenderCache = new Map();
  clearSelectionToSelected();
  updateSearchColumns();
  renderColumnPopover();
  renderColumnOverview();
  updateFileStats();
  syncAppDataState();
  if (window.matchMedia(LAYOUT_QUERIES.desktop).matches && els.detailPanel.classList.contains("collapsed")) {
    toggleDetailPanel({ animate: false });
  }
  startDatasetView();
  renderDetail();
  checkForRecoveryDraft();
  els.columnsButton.disabled = !state.headers.length;
  els.addColumnButton.disabled = !state.headers.length;
  els.concatenateColumnButton.disabled = !state.headers.length;
  els.rowFilterButton.disabled = !state.rows.length;
  els.clearAllFiltersButton.disabled = !state.headers.length;
  els.exportFormatSelect.disabled = !state.rows.length;
  els.exportSplitModeSelect.disabled = !state.rows.length;
  els.exportSplitCountInput.disabled = !state.rows.length;
  els.exportSplitRowsInput.disabled = !state.rows.length;
  els.exportSplitSizeInput.disabled = !state.rows.length;
  // 换了数据集，上一个文件的拆分范围不能留下来继续用
  els.exportSplitModeSelect.value = "none";
  state.exportCustomRanges = [];
  els.exportCsvButton.disabled = !state.rows.length;
  els.exportMenuButton.disabled = !state.rows.length;
  updateClipboardImportButton();
  setProgress(1, "解析完成");
}

function refreshIssuesAfterCellEdits(rowIndexes) {
  const touchedRows = new Set([...rowIndexes].filter((rowIndex) => Number.isInteger(rowIndex) && rowIndex >= 0));
  const keepUntouchedRowIssue = (issue) => !touchedRows.has((issue.rowNumber || 0) - 2);
  state.issues = {
    duplicateColumns: detectDuplicateHeaderIssues(state.headers),
    inconsistentRows: (state.issues.inconsistentRows || []).filter(keepUntouchedRowIssue),
    sparseRows: (state.issues.sparseRows || []).filter(keepUntouchedRowIssue),
    longFields: (state.issues.longFields || []).filter(keepUntouchedRowIssue),
  };
  [...touchedRows]
    .sort((left, right) => left - right)
    .forEach((rowIndex) => appendRowIssues(state.issues, state.headers, state.rows[rowIndex], rowIndex));
}
