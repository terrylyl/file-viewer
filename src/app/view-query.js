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

function settlePendingColumnScans(outcome, message) {
  // 活动界面可以在收到取消回执时重发请求。只结算当前这批 token。
  for (const [columnKey, token] of [...state.columnValueTokens]) {
    applyColumnScanReply({ type: `unique-values-${outcome}`, token, columnIndex: Number(columnKey), message });
  }
  for (const [columnKey, token] of [...state.columnProfileTokens]) {
    applyColumnScanReply({ type: `column-profile-${outcome}`, token, columnIndex: Number(columnKey), message });
  }
}

function failIndexedQueryRequest(kind, token, message, columnIndex) {
  if (kind === "query") {
    if (token === state.queryToken) els.leftStatus.textContent = `大文件计算失败：${message}`;
    return;
  }
  applyColumnScanReply({ type: `${kind}-error`, token, columnIndex, message });
}

function applyIndexedSessionMessage(message) {
  if (message.type === "progress" || message.type === "query-progress") {
    if (message.type === "progress" || message.token === state.queryToken) setProgress(message.progress, message.stage);
    return true;
  }
  if (message.type === "query-complete") {
    if (message.token === state.queryToken) applyQueryResult(message.result || { viewIndices: [], matchedRows: [] });
    return true;
  }
  if (message.type === "query-error") {
    failIndexedQueryRequest("query", message.token, message.message);
    return true;
  }
  return applyColumnScanReply(message);
}

function reportIndexedSessionError(message) {
  settlePendingColumnScans("error", message);
  els.leftStatus.textContent = `大文件 Worker 已停止：${message}`;
}

function postQueryWorkerRequest(kind, token, payload) {
  const indexed = isLargeDataMode();
  const data = indexed ? state.largeData : null;
  if (data?.workerError) {
    const message = data.workerError.message;
    // 失败走与 Worker 回执一致的异步顺序，避免被当前界面渲染覆盖。
    queueMicrotask(() => {
      if (state.largeData === data) failIndexedQueryRequest(kind, token, message, payload.columnIndex);
    });
    return;
  }
  const worker = indexed ? state.largeDataWorker : state.queryWorker;
  worker.postMessage({ kind, token, ...(indexed ? {} : { version: state.queryRowsVersion }), ...payload });
}

function seedQueryWorker() {
  terminateQueryWorker();
  if (!state.rows.length) return;
  let worker = null;
  const useInMemoryQuery = (message) => {
    if (worker !== state.queryWorker) return;
    terminateQueryWorker();
    settlePendingColumnScans("cancelled");
    recomputeView();
    els.leftStatus.textContent = `筛选 Worker 已停止，已切换为本地计算：${message}`;
  };
  try {
    worker = createQueryWorker();
  } catch (error) {
    useInMemoryQuery(error.message);
    return;
  }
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
  worker.onerror = (event) => {
    event.preventDefault?.();
    useInMemoryQuery(event.message || "后台计算意外结束");
  };
  worker.onmessageerror = () => useInMemoryQuery("Worker 返回的数据无法读取");
  try {
    worker.postMessage({
      kind: "set-data",
      version,
      chunks: state.rowChunks,
      rowCount: state.rows.length,
      chunkSize: ROW_CHUNK_SIZE,
    });
  } catch (error) {
    useInMemoryQuery(error.message);
  }
}

function startDatasetView() {
  if (isLargeDataMode()) {
    recomputeView();
    return;
  }
  seedQueryWorker();
  // 空数据集不启动查询 Worker，必须直接替换旧视图。
  if (!state.rows.length) applyQueryResult({ viewIndices: [], matchedRows: [] });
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
  const indexed = isLargeDataMode();
  const normalized = (changes || [])
    .filter((change) => Number.isInteger(change.rowIndex) && Number.isInteger(change.columnIndex))
    .map((change) => ({
      rowIndex: change.rowIndex,
      columnIndex: change.columnIndex,
      value: getDataCellValue(change.rowIndex, change.columnIndex) ?? "",
      ...(indexed && getCellDerivedOverride(change.rowIndex, change.columnIndex) === false ? { followSource: true } : {}),
    }));
  if (!normalized.length) return;
  state.queryToken += 1;
  if (indexed) {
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

function computeViewSync(request = getViewQueryRequest()) {
  const getRow = (rowIndex) => state.rows[rowIndex];
  return runViewQuery(request, state.rows.length, getRow, (columnIndex) =>
    findDuplicateColumnValues(state.rows.length, getRow, columnIndex));
}

function applyQueryResult(result) {
  const indexed = isLargeDataMode();
  visibleRows.replace(result.viewIndices, indexed);
  state.matchedRows = indexed
    ? result.matchedRows && typeof result.matchedRows.length === "number" ? result.matchedRows : new Uint32Array()
    : new Set(Array.isArray(result.matchedRows) ? result.matchedRows : []);
  normalizeSelectionForCurrentView();
  els.rightStatus.textContent = `${visibleRows.length} / ${state.rows.length} 行 · ${state.headers.length} 列`;
  renderFilteredRowStats();
  updateExportPanel();
  renderColumnOverview();
  renderGrid();
  renderDetail();
}

function recomputeView() {
  const request = getViewQueryRequest();
  if (runQueryInWorker(request)) return;
  applyQueryResult(computeViewSync(request));
}
