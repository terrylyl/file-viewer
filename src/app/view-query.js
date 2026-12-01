function terminateQueryWorker() {
  state.queryToken += 1;
  if (state.queryWorker) state.queryWorker.terminate();
  state.queryWorker = null;
  state.queryWorkerReadyVersion = 0;
  state.queryWorkerDirty = false;
}

function canUseQueryWorker() {
  // 索引数据没有同步读行路径。Worker 停止后，异步请求仍应返回明确错误。
  if (isLargeDataMode()) return true;
  return Boolean(
    state.queryWorker &&
    state.queryWorkerReadyVersion === state.queryRowsVersion &&
    !state.queryWorkerDirty,
  );
}

function applyColumnScanReply(message) {
  return applyColumnValueReply(message, columnFilterMenu.onValuesReply) || applyColumnProfileReply(message);
}

function failIndexedQueryRequest(kind, token, message, columnIndex) {
  if (kind === "query") {
    if (token === state.queryToken) els.leftStatus.textContent = `大文件计算失败：${message}`;
    return;
  }
  applyColumnScanReply({ type: `${kind}-error`, token, columnIndex, message });
}

function postQueryWorkerRequest(kind, token, payload) {
  const indexed = isLargeDataMode();
  if (indexed && state.largeData.workerError) {
    failIndexedQueryRequest(kind, token, state.largeData.workerError.message, payload.columnIndex);
    return;
  }
  const worker = indexed ? state.largeDataWorker : state.queryWorker;
  worker.postMessage({ kind, token, ...(indexed ? {} : { version: state.queryRowsVersion }), ...payload });
}

function seedQueryWorker() {
  terminateQueryWorker();
  if (!state.rows.length) return;
  const worker = createQueryWorker();
  const version = state.queryRowsVersion + 1;
  state.queryRowsVersion = version;
  state.queryWorker = worker;
  worker.onmessage = (event) => {
    if (worker !== state.queryWorker) return;
    const message = event.data || {};
    if (message.version !== state.queryRowsVersion) return;
    if (message.type === "ready") {
      if (state.queryWorkerDirty) {
        seedQueryWorker();
        return;
      }
      state.queryWorkerReadyVersion = message.version;
      recomputeView();
      return;
    }
    if (message.type === "query-complete") {
      if (message.token !== state.queryToken) return;
      applyQueryResult(message.result || { viewIndices: [], matchedRows: [] });
      return;
    }
    if (message.type === "query-error") {
      if (message.token !== state.queryToken) return;
      els.leftStatus.textContent = `筛选计算失败：${message.message}`;
      applyQueryResult(computeViewSync());
      return;
    }
    applyColumnScanReply(message);
  };
  worker.postMessage({
    kind: "set-data",
    version,
    chunks: state.rowChunks,
    rowCount: state.rows.length,
    chunkSize: ROW_CHUNK_SIZE,
  });
}

function serializeActiveColumnFilters() {
  return Object.entries(state.columnFilters).map(([columnKey, filter]) => {
    const mode = filter.mode === "exclude" ? "exclude" : filter.mode === "all" ? "all" : "include";
    const sourceValues = filter.values || new Set();
    return {
      columnIndex: Number(columnKey),
      mode,
      values: [...sourceValues],
      condition: filter.condition ? { ...filter.condition } : null,
    };
  });
}

function getViewQueryRequest() {
  return {
    query: els.searchInput.value,
    caseSensitive: els.caseSensitiveInput.checked,
    selectedColumn: Number(els.searchColumnSelect.value),
    matchedOnly: els.matchedOnlyInput.checked,
    filters: serializeActiveColumnFilters(),
    duplicateColumns: [...state.duplicateFilters],
    hiddenRows: [...state.hiddenRows],
    sort: { ...state.sort },
    rowWindow: { ...state.rowWindow },
  };
}

function patchQueryWorkerCells(changes) {
  const normalized = (changes || [])
    .filter((change) => Number.isInteger(change.rowIndex) && Number.isInteger(change.columnIndex))
    .map((change) => ({
      rowIndex: change.rowIndex,
      columnIndex: change.columnIndex,
      value: getDataCellValue(change.rowIndex, change.columnIndex) ?? "",
    }));
  if (!normalized.length) return;
  state.queryToken += 1;
  if (isLargeDataMode()) {
    runLargeDataMutation("patch-cells", { changes: normalized }).catch((error) => {
      els.leftStatus.textContent = `保存大文件编辑失败：${error.message}`;
    });
    return;
  }
  if (!canUseQueryWorker()) {
    state.queryWorkerDirty = Boolean(state.queryWorker);
    return;
  }
  state.queryWorker.postMessage({
    kind: "patch-cells",
    version: state.queryRowsVersion,
    changes: normalized,
  });
}

function runQueryInWorker(request) {
  if (!canUseQueryWorker()) return false;
  const token = state.queryToken + 1;
  state.queryToken = token;
  postQueryWorkerRequest("query", token, { request });
  return true;
}

function rebuildVisibleRowPositionMap() {
  // 大文件模式不能给几百万行都建 Map，改为在 getVisibleRowPosition 里按需记忆少量查询结果。
  state.largeRowPositionMemo = new Map();
  if (isLargeDataMode()) {
    state.rowPositionMap = new Map();
    return;
  }
  state.rowPositionMap = new Map();
  state.viewIndices.forEach((rowIndex, position) => {
    state.rowPositionMap.set(rowIndex, position);
  });
}

function computeViewSync(request = getViewQueryRequest()) {
  const getRow = (rowIndex) => state.rows[rowIndex];
  return runViewQuery(request, state.rows.length, getRow, (columnIndex) =>
    findDuplicateColumnValues(state.rows.length, getRow, columnIndex));
}

function applyQueryResult(result) {
  state.viewIndices = result.viewIndices && typeof result.viewIndices.length === "number" ? result.viewIndices : [];
  state.matchedRows = isLargeDataMode()
    ? result.matchedRows && typeof result.matchedRows.length === "number" ? result.matchedRows : new Uint32Array()
    : new Set(Array.isArray(result.matchedRows) ? result.matchedRows : []);
  rebuildVisibleRowPositionMap();
  normalizeSelectionForCurrentView();
  els.rightStatus.textContent = `${state.viewIndices.length} / ${state.rows.length} 行 · ${state.headers.length} 列`;
  renderFilteredRowStats();
  renderColumnOverview();
  renderGrid();
  renderDetail();
}

function recomputeView() {
  const request = getViewQueryRequest();
  if (runQueryInWorker(request)) return;
  applyQueryResult(computeViewSync(request));
}
