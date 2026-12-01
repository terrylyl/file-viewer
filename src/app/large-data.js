function estimateLargeTextBytes(value) {
  return String(value == null ? "" : value).length * 2 + 16;
}

function estimateLargeRowBytes(row) {
  return (row || []).reduce((sum, value) => sum + estimateLargeTextBytes(value), 32);
}

function setLargeWeightedCacheEntry(cache, key, value, bytes, sizeKey, maxBytes) {
  const existing = cache.get(key);
  if (existing) state.largeData[sizeKey] -= existing.bytes;
  cache.delete(key);
  cache.set(key, { ...value, bytes });
  state.largeData[sizeKey] += bytes;
  while (state.largeData[sizeKey] > maxBytes && cache.size > 1) {
    const oldestKey = cache.keys().next().value;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    state.largeData[sizeKey] -= oldest?.bytes || 0;
  }
}

function cacheLargePreview(entry) {
  const bytes = estimateLargeRowBytes(entry.row) + (entry.lengths?.length || 0) * 8;
  setLargeWeightedCacheEntry(
    state.largeData.previewCache,
    entry.rowIndex,
    { row: entry.row, lengths: entry.lengths || [] },
    bytes,
    "previewCacheBytes",
    LARGE_PREVIEW_CACHE_MAX_BYTES,
  );
}

function cacheLargeCell(cell) {
  const key = getCellKey(cell.rowIndex, cell.columnIndex);
  setLargeWeightedCacheEntry(
    state.largeData.cellCache,
    key,
    { value: String(cell.value ?? "") },
    estimateLargeTextBytes(cell.value),
    "cellCacheBytes",
    LARGE_CELL_CACHE_MAX_BYTES,
  );
}

function cacheLargeFullRow(rowIndex, row) {
  const bytes = estimateLargeRowBytes(row);
  const existing = state.largeData.rowCache.get(rowIndex);
  if (existing) state.largeData.rowCacheBytes -= estimateLargeRowBytes(existing);
  state.largeData.rowCache.delete(rowIndex);
  state.largeData.rowCache.set(rowIndex, row);
  state.largeData.rowCacheBytes += bytes;
  while (state.largeData.rowCacheBytes > LARGE_FULL_ROW_CACHE_MAX_BYTES && state.largeData.rowCache.size > 1) {
    const oldestKey = state.largeData.rowCache.keys().next().value;
    const oldest = state.largeData.rowCache.get(oldestKey);
    state.largeData.rowCache.delete(oldestKey);
    state.largeData.rowCacheBytes -= estimateLargeRowBytes(oldest);
  }
}

function syncLargePreviewAfterCellChange(rowIndex, columnIndex, value, followSource = false) {
  if (!isLargeDataMode()) return;
  if (followSource) {
    state.largeData.editedValues.delete(getCellKey(rowIndex, columnIndex));
    return;
  }
  state.largeData.editedValues.set(getCellKey(rowIndex, columnIndex), String(value ?? ""));
  const preview = state.largeData.previewCache.get(rowIndex);
  if (preview) {
    preview.row[columnIndex] = String(value ?? "").slice(0, CELL_PREVIEW_SAMPLE_CHARS);
    preview.lengths[columnIndex] = String(value ?? "").length;
  }
  cacheLargeCell({ rowIndex, columnIndex, value });
}

function invalidateLargePendingReads(data) {
  data.readRevision += 1;
  data.pendingPreviewRows = new Set();
  data.pendingCellKeys = new Map();
}

function invalidateLargeDerivedCells(cells) {
  const data = state.largeData;
  invalidateLargePendingReads(data);
  for (const { rowIndex, columnIndex } of cells) {
    const row = data.rowCache.get(rowIndex);
    if (row && data.rowCache.delete(rowIndex)) data.rowCacheBytes -= estimateLargeRowBytes(row);
    const preview = data.previewCache.get(rowIndex);
    if (preview && data.previewCache.delete(rowIndex)) data.previewCacheBytes -= preview.bytes;
    const key = getCellKey(rowIndex, columnIndex);
    const cell = data.cellCache.get(key);
    if (cell && data.cellCache.delete(key)) data.cellCacheBytes -= cell.bytes;
  }
}

function resetLargeColumnCaches(removedColumnIndex = null) {
  const data = state.largeData;
  invalidateLargePendingReads(data);
  data.rowCache.clear();
  data.previewCache.clear();
  data.cellCache.clear();
  data.rowCacheBytes = 0;
  data.previewCacheBytes = 0;
  data.cellCacheBytes = 0;
  if (removedColumnIndex !== null) data.editedValues = reindexCellKeyMap(data.editedValues, removedColumnIndex);
}

function canRunLargeExpensiveOperation() {
  return !isLargeDataMode() || Number(state.file?.size || 0) <= LARGE_EXPENSIVE_OPERATION_MAX_BYTES;
}

function requestLargeData(kind, payload) {
  const data = state.largeData;
  if (data.workerError) return Promise.reject(data.workerError);
  if (data.pendingMutation && kind.startsWith("get-")) {
    return data.pendingMutation.then(() => {
      if (data !== state.largeData) throw new Error("数据集已更换");
      return requestLargeData(kind, payload);
    });
  }
  const token = ++data.nextRequestToken;
  return new Promise((resolve, reject) => {
    data.pendingRequests.set(token, { resolve, reject });
    try {
      state.largeDataWorker.postMessage({ kind, token, ...payload });
    } catch (error) {
      data.pendingRequests.delete(token);
      reject(error);
    }
  });
}

function requestLargePreviews(rowIndices) {
  if (!isLargeDataMode()) return Promise.resolve([]);
  const data = state.largeData;
  const { readRevision, pendingPreviewRows } = data;
  const indices = [...new Set(rowIndices || [])].filter((rowIndex) =>
    Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < state.rows.length &&
      !data.previewCache.has(rowIndex) && !data.rowCache.has(rowIndex) &&
      !pendingPreviewRows.has(rowIndex),
  );
  if (!indices.length) return Promise.resolve([]);
  indices.forEach((rowIndex) => pendingPreviewRows.add(rowIndex));
  return requestLargeData("get-previews", { indices })
    .then(({ rows }) => {
      if (data !== state.largeData || readRevision !== data.readRevision) return [];
      rows.forEach(cacheLargePreview);
      return rows;
    })
    .finally(() => indices.forEach((rowIndex) => pendingPreviewRows.delete(rowIndex)));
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

function requestLargeCell(rowIndex, columnIndex) {
  if (!isLargeDataMode()) return Promise.resolve(null);
  const data = state.largeData;
  const { readRevision, pendingCellKeys } = data;
  const key = getCellKey(rowIndex, columnIndex);
  const cachedValue = getDataCellValue(rowIndex, columnIndex);
  if (cachedValue !== undefined) return Promise.resolve({ rowIndex, columnIndex, value: cachedValue });
  const pending = pendingCellKeys.get(key);
  if (pending) return pending;
  const promise = requestLargeData("get-cell", { rowIndex, columnIndex })
    .then(({ cell }) => {
      if (cell && data === state.largeData && readRevision === data.readRevision) cacheLargeCell(cell);
      return cell;
    })
    .finally(() => pendingCellKeys.delete(key));
  pendingCellKeys.set(key, promise);
  return promise;
}

function prefetchLargeCell(rowIndex, columnIndex, options = {}) {
  if (!isLargeDataMode()) return;
  const data = state.largeData;
  requestLargeCell(rowIndex, columnIndex).then((cell) => {
    if (data !== state.largeData || !cell) return;
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    if (data === state.largeData) els.leftStatus.textContent = `读取完整单元格失败：${error.message}`;
  });
}

function requestLargeRows(rowIndices, options = {}) {
  if (!isLargeDataMode()) return Promise.resolve((rowIndices || []).map((rowIndex) => getDataRow(rowIndex)));
  const data = state.largeData;
  const { readRevision } = data;
  const indices = [...new Set(rowIndices || [])].filter((rowIndex) =>
    Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < state.rows.length,
  );
  if (!indices.length) return Promise.resolve([]);
  return requestLargeData("get-rows", { indices }).then(({ rows }) => {
    if (options.cache === true) {
      if (data !== state.largeData || readRevision !== data.readRevision) return [];
      rows.forEach(({ rowIndex, row }) => cacheLargeFullRow(rowIndex, row));
    }
    return rows;
  });
}

function prefetchLargeRows(rowIndices, options = {}) {
  if (!isLargeDataMode()) return;
  const data = state.largeData;
  requestLargeRows(rowIndices, { cache: true }).then((rows) => {
    if (data !== state.largeData || !rows.length) return;
    renderGrid();
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    if (data === state.largeData) els.leftStatus.textContent = `读取大文件数据失败：${error.message}`;
  });
}

async function getLargeDataRows(rowIndices) {
  if (!isLargeDataMode()) return (rowIndices || []).map((rowIndex) => getDataRow(rowIndex));
  const rows = await requestLargeRows(rowIndices, { cache: false });
  const rowsByIndex = new Map(rows.map(({ rowIndex, row }) => [rowIndex, row]));
  return (rowIndices || []).map((rowIndex) => rowsByIndex.get(rowIndex));
}

function initializeLargeDataWorker(worker, result) {
  terminateQueryWorker();
  state.largeDataWorker = worker;
  const data = state.largeData = {
    rowCache: new Map(),
    rowCacheBytes: 0,
    previewCache: new Map(),
    previewCacheBytes: 0,
    cellCache: new Map(),
    cellCacheBytes: 0,
    pendingRequests: new Map(),
    pendingPreviewRows: new Set(),
    pendingCellKeys: new Map(),
    editedValues: new Map(),
    nextRequestToken: 0,
    readRevision: 0,
    pendingMutation: null,
    workerError: null,
  };
  state.rows = createLargeRows(result.rowCount || 0);
  state.rowChunks = [];
  worker.onmessage = (event) => {
    if (worker !== state.largeDataWorker || data.workerError) return;
    const message = event.data || {};
    if (message.type === "progress") {
      setProgress(message.progress, message.stage);
      return;
    }
    if (message.type === "query-progress") {
      if (message.token === state.queryToken) setProgress(message.progress, message.stage);
      return;
    }
    if (message.type === "query-complete") {
      if (message.token !== state.queryToken) return;
      applyQueryResult(message.result || { viewIndices: [], matchedRows: [] });
      return;
    }
    if (message.type === "query-error") {
      failIndexedQueryRequest("query", message.token, message.message);
      return;
    }
    if (applyColumnScanReply(message)) return;
    const pending = data.pendingRequests.get(message.token);
    if (!pending) return;
    data.pendingRequests.delete(message.token);
    if (message.type === "error") pending.reject(new Error(message.message));
    else pending.resolve(message);
  };
  const handleLargeWorkerFailure = (message) => {
    if (worker !== state.largeDataWorker || data.workerError) return;
    data.workerError = new Error(message);
    worker.terminate();
    rejectLargeDataRequests(data, data.workerError);
    settlePendingColumnScans("error", message);
    els.leftStatus.textContent = `大文件 Worker 已停止：${message}`;
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    handleLargeWorkerFailure(event.message || "可能是浏览器内存不足或原文件读取失败");
  };
  worker.onmessageerror = () => handleLargeWorkerFailure("Worker 返回的数据无法读取");
}

function rejectLargeDataRequests(data, error) {
  for (const pending of data.pendingRequests.values()) pending.reject(error);
  data.pendingRequests.clear();
}

function endLargeDataSession() {
  const data = state.largeData;
  state.largeDataWorker?.terminate();
  state.largeDataWorker = null;
  state.largeData = null;
  if (data) rejectLargeDataRequests(data, new Error("数据集已更换"));
}

async function runLargeDataMutation(kind, payload) {
  const data = state.largeData;
  const pending = requestLargeData(kind, payload);
  data.pendingMutation = pending;
  try {
    await pending;
  } catch (error) {
    if (data === state.largeData) throw error;
  } finally {
    if (data.pendingMutation === pending) data.pendingMutation = null;
  }
  return data === state.largeData;
}
