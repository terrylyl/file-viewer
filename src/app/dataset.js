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

function updateSheetSelect(sheetNames = [], activeSheetName = "") {
  state.excelSheetNames = sheetNames;
  state.activeSheetName = activeSheetName;
  els.sheetSelect.innerHTML = "";
  if (!sheetNames.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "未加载";
    els.sheetSelect.appendChild(option);
    els.sheetSelect.disabled = true;
    els.sheetSelectLabel.hidden = true;
    return;
  }
  for (const sheetName of sheetNames) {
    const option = document.createElement("option");
    option.value = sheetName;
    option.textContent = sheetName;
    els.sheetSelect.appendChild(option);
  }
  els.sheetSelect.value = activeSheetName || sheetNames[0];
  els.sheetSelect.disabled = sheetNames.length <= 1;
  els.sheetSelectLabel.hidden = false;
}

function resetExcelWorkbook() {
  if (state.excelWorker) state.excelWorker.terminate();
  state.excelWorker = null;
  updateSheetSelect([], "");
}

function setMobileToolsExpanded(expanded) {
  els.toolbar.classList.toggle("mobile-expanded", expanded);
  els.mobileToolsButton.setAttribute("aria-expanded", String(expanded));
  els.mobileToolsButton.textContent = expanded ? "收起工具" : "工具";
}

function updateClipboardImportButton() {
  els.clipboardImportButton.disabled = Boolean(state.headers.length || state.rows.length);
  els.clipboardImportButton.title = els.clipboardImportButton.disabled
    ? "已载入数据；如需从剪贴板导入，请刷新页面"
    : "从剪贴板导入表格";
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
  if (result.largeWorker) {
    terminateQueryWorker();
    initializeLargeDataWorker(result.largeWorker, result.rowCount, {
      onMessage: applyIndexedSessionMessage,
      onFailure: reportIndexedSessionError,
    });
  } else {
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
  state.customColumns = new Map();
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
