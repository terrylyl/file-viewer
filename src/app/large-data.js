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

function syncLargePreviewAfterCellChange(rowIndex, columnIndex, value) {
  if (!isLargeDataMode()) return;
  state.largeData.editedValues.set(getCellKey(rowIndex, columnIndex), String(value ?? ""));
  const preview = state.largeData.previewCache.get(rowIndex);
  if (preview) {
    // 多留一个字符，summarize() 才能识别出编辑后的长文本同样是被截断显示的
    preview.row[columnIndex] = String(value ?? "").slice(0, PREVIEW_LIMIT + 1);
    preview.lengths[columnIndex] = String(value ?? "").length;
  }
  cacheLargeCell({ rowIndex, columnIndex, value });
}

function canRunLargeExpensiveOperation() {
  return !isLargeDataMode() || Number(state.file?.size || 0) <= LARGE_EXPENSIVE_OPERATION_MAX_BYTES;
}

function requestLargePreviews(rowIndices) {
  if (!isLargeDataMode()) return Promise.resolve([]);
  const indices = [...new Set(rowIndices || [])].filter((rowIndex) =>
    Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < state.rows.length &&
      !state.largeData.previewCache.has(rowIndex) && !state.largeData.rowCache.has(rowIndex) &&
      !state.largeData.pendingPreviewRows.has(rowIndex),
  );
  if (!indices.length) return Promise.resolve([]);
  const token = state.largeData.nextPreviewToken + 1;
  state.largeData.nextPreviewToken = token;
  indices.forEach((rowIndex) => state.largeData.pendingPreviewRows.add(rowIndex));
  return new Promise((resolve, reject) => {
    state.largeData.pendingPreviews.set(token, { resolve, reject, indices });
    state.largeDataWorker.postMessage({ kind: "get-previews", token, indices, previewChars: PREVIEW_LIMIT });
  });
}

function prefetchLargePreviews(rowIndices) {
  if (!isLargeDataMode()) return;
  requestLargePreviews(rowIndices).then((rows) => {
    if (!rows.length) return;
    renderRowsOnly();
  }).catch((error) => {
    els.leftStatus.textContent = `读取大文件预览失败：${error.message}`;
  });
}

function requestLargeCell(rowIndex, columnIndex) {
  if (!isLargeDataMode()) return Promise.resolve(null);
  const key = getCellKey(rowIndex, columnIndex);
  const cachedValue = getDataCellValue(rowIndex, columnIndex);
  if (cachedValue !== undefined) return Promise.resolve({ rowIndex, columnIndex, value: cachedValue });
  const pending = state.largeData.pendingCellKeys.get(key);
  if (pending) return pending;
  const token = state.largeData.nextCellToken + 1;
  state.largeData.nextCellToken = token;
  const promise = new Promise((resolve, reject) => {
    state.largeData.pendingCells.set(token, { resolve, reject, key });
    state.largeDataWorker.postMessage({ kind: "get-cell", token, rowIndex, columnIndex });
  });
  state.largeData.pendingCellKeys.set(key, promise);
  return promise;
}

function prefetchLargeCell(rowIndex, columnIndex, options = {}) {
  if (!isLargeDataMode()) return;
  requestLargeCell(rowIndex, columnIndex).then((cell) => {
    if (!cell) return;
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    els.leftStatus.textContent = `读取完整单元格失败：${error.message}`;
  });
}

function requestLargeRows(rowIndices, options = {}) {
  if (!isLargeDataMode()) return Promise.resolve((rowIndices || []).map((rowIndex) => getDataRow(rowIndex)));
  const indices = [...new Set(rowIndices || [])].filter((rowIndex) =>
    Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < state.rows.length,
  );
  if (!indices.length) return Promise.resolve([]);
  const token = state.largeData.nextRowToken + 1;
  state.largeData.nextRowToken = token;
  return new Promise((resolve, reject) => {
    state.largeData.pendingRows.set(token, { resolve, reject, cache: options.cache === true });
    state.largeDataWorker.postMessage({ kind: "get-rows", token, indices });
  });
}

function prefetchLargeRows(rowIndices, options = {}) {
  if (!isLargeDataMode()) return;
  requestLargeRows(rowIndices, { cache: true }).then((rows) => {
    if (!rows.length) return;
    renderGrid();
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    els.leftStatus.textContent = `读取大文件数据失败：${error.message}`;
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
  state.largeData = {
    rowCache: new Map(),
    rowCacheBytes: 0,
    previewCache: new Map(),
    previewCacheBytes: 0,
    cellCache: new Map(),
    cellCacheBytes: 0,
    pendingRows: new Map(),
    pendingPreviews: new Map(),
    pendingPreviewRows: new Set(),
    pendingCells: new Map(),
    pendingCellKeys: new Map(),
    editedValues: new Map(),
    nextRowToken: 0,
    nextPreviewToken: 0,
    nextCellToken: 0,
    nextQueryToken: 0,
    pendingMutations: new Map(),
  };
  state.rows = createLargeRows(result.rowCount || 0);
  state.rowChunks = [];
  worker.onmessage = (event) => {
    if (worker !== state.largeDataWorker) return;
    const message = event.data || {};
    if (message.type === "progress") {
      setProgress(message.progress, message.stage);
      return;
    }
    if (message.type === "operation-progress") {
      if (message.token === state.queryToken) setProgress(message.progress, message.stage);
      return;
    }
    if (message.type === "rows") {
      const pending = state.largeData.pendingRows.get(message.token);
      state.largeData.pendingRows.delete(message.token);
      if (pending?.cache) (message.rows || []).forEach(({ rowIndex, row }) => cacheLargeFullRow(rowIndex, row));
      if (pending) pending.resolve(message.rows || []);
      return;
    }
    if (message.type === "previews") {
      const pending = state.largeData.pendingPreviews.get(message.token);
      state.largeData.pendingPreviews.delete(message.token);
      pending?.indices.forEach((rowIndex) => state.largeData.pendingPreviewRows.delete(rowIndex));
      (message.rows || []).forEach(cacheLargePreview);
      if (pending) pending.resolve(message.rows || []);
      return;
    }
    if (message.type === "cell") {
      const pending = state.largeData.pendingCells.get(message.token);
      state.largeData.pendingCells.delete(message.token);
      if (pending?.key) state.largeData.pendingCellKeys.delete(pending.key);
      if (message.cell) cacheLargeCell(message.cell);
      if (pending) pending.resolve(message.cell || null);
      return;
    }
    if (message.type === "query-complete") {
      if (message.token !== state.queryToken) return;
      applyQueryResult(message.result || { viewIndices: [], matchedRows: [] });
      return;
    }
    if (applyColumnValueReply(message) || applyColumnProfileReply(message)) return;
    if (message.type === "patched" || message.type === "columns-transformed") {
      const pending = state.largeData.pendingMutations.get(message.token);
      state.largeData.pendingMutations.delete(message.token);
      if (pending) pending.resolve();
      return;
    }
    if (message.type === "error") {
      const rowPending = state.largeData.pendingRows.get(message.token);
      state.largeData.pendingRows.delete(message.token);
      if (rowPending) rowPending.reject(new Error(message.message));
      const previewPending = state.largeData.pendingPreviews.get(message.token);
      state.largeData.pendingPreviews.delete(message.token);
      previewPending?.indices.forEach((rowIndex) => state.largeData.pendingPreviewRows.delete(rowIndex));
      if (previewPending) previewPending.reject(new Error(message.message));
      const cellPending = state.largeData.pendingCells.get(message.token);
      state.largeData.pendingCells.delete(message.token);
      if (cellPending?.key) state.largeData.pendingCellKeys.delete(cellPending.key);
      if (cellPending) cellPending.reject(new Error(message.message));
      const mutationPending = state.largeData.pendingMutations.get(message.token);
      state.largeData.pendingMutations.delete(message.token);
      if (mutationPending) mutationPending.reject(new Error(message.message));
      if (message.token === state.queryToken) els.leftStatus.textContent = `大文件计算失败：${message.message}`;
    }
  };
  const handleLargeWorkerFailure = (message) => {
    if (worker !== state.largeDataWorker || !state.largeData) return;
    const error = new Error(message);
    for (const pending of state.largeData.pendingRows.values()) pending.reject(error);
    for (const pending of state.largeData.pendingPreviews.values()) pending.reject(error);
    for (const pending of state.largeData.pendingCells.values()) pending.reject(error);
    for (const pending of state.largeData.pendingMutations.values()) pending.reject(error);
    state.largeData.pendingRows.clear();
    state.largeData.pendingPreviews.clear();
    state.largeData.pendingPreviewRows.clear();
    state.largeData.pendingCells.clear();
    state.largeData.pendingCellKeys.clear();
    state.largeData.pendingMutations.clear();
    els.leftStatus.textContent = `大文件 Worker 已停止：${message}`;
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    handleLargeWorkerFailure(event.message || "可能是浏览器内存不足或原文件读取失败");
  };
  worker.onmessageerror = () => handleLargeWorkerFailure("Worker 返回的数据无法读取");
}

function runLargeDataMutation(kind, payload) {
  if (!isLargeDataMode()) return Promise.resolve();
  const token = state.largeData.nextQueryToken + 1;
  state.largeData.nextQueryToken = token;
  return new Promise((resolve, reject) => {
    state.largeData.pendingMutations.set(token, { resolve, reject });
    state.largeDataWorker.postMessage({ kind, token, ...payload });
  });
}
