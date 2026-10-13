let queryChunks = [];
let queryRowCount = 0;
let queryChunkSize = 5000;
const duplicateValueCache = new Map();

function getQueryRow(index) {
  if (index < 0 || index >= queryRowCount) return null;
  const chunk = queryChunks[Math.floor(index / queryChunkSize)];
  return chunk ? chunk[index % queryChunkSize] || null : null;
}

function getDuplicateValues(columnIndex) {
  if (!duplicateValueCache.has(columnIndex)) {
    duplicateValueCache.set(columnIndex, findDuplicateColumnValues(queryRowCount, getQueryRow, columnIndex));
  }
  return duplicateValueCache.get(columnIndex);
}

function runQuery(request) {
  return runViewQuery(request, queryRowCount, getQueryRow, getDuplicateValues);
}

function computeUniqueValues(columnIndex) {
  return listColumnUniqueValues(queryRowCount, getQueryRow, columnIndex);
}

function computeColumnProfile(columnIndex) {
  return buildColumnProfile(queryRowCount, (rowIndex) => getQueryRow(rowIndex)?.[columnIndex] ?? "");
}

self.__QUERY_CORE__ = {
  tokenizeListCellValue,
  evaluateColumnFilterCondition,
  rowPassesColumnFilters,
  normalizeRowWindow,
  applyRowWindow,
};

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.kind === "set-data") {
    queryChunks = Array.isArray(message.chunks) ? message.chunks : [];
    queryRowCount = Number.isInteger(message.rowCount) ? message.rowCount : queryChunks.reduce((sum, chunk) => sum + chunk.length, 0);
    queryChunkSize = Number.isInteger(message.chunkSize) && message.chunkSize > 0 ? message.chunkSize : 5000;
    duplicateValueCache.clear();
    self.postMessage({ type: "ready", version: message.version });
    return;
  }
  if (message.kind === "patch-cells") {
    for (const change of message.changes || []) {
      const row = getQueryRow(change.rowIndex);
      if (!row) continue;
      row[change.columnIndex] = String(change.value ?? "");
      duplicateValueCache.delete(change.columnIndex);
    }
    return;
  }
  if (message.kind === "query") {
    try {
      const result = runQuery(message.request || {});
      self.postMessage({
        type: "query-complete",
        token: message.token,
        version: message.version,
        result,
      });
    } catch (error) {
      self.postMessage({
        type: "query-error",
        token: message.token,
        version: message.version,
        message: error && error.message ? error.message : String(error),
      });
    }
  }
  if (message.kind === "unique-values") {
    try {
      self.postMessage({
        type: "unique-values-complete",
        token: message.token,
        version: message.version,
        columnIndex: message.columnIndex,
        values: computeUniqueValues(message.columnIndex),
      });
    } catch (error) {
      self.postMessage({
        type: "unique-values-error",
        token: message.token,
        version: message.version,
        columnIndex: message.columnIndex,
        message: error && error.message ? error.message : String(error),
      });
    }
  }
  if (message.kind === "column-profile") {
    try {
      self.postMessage({
        type: "column-profile-complete",
        token: message.token,
        version: message.version,
        columnIndex: message.columnIndex,
        profile: computeColumnProfile(message.columnIndex),
      });
    } catch (error) {
      self.postMessage({
        type: "column-profile-error",
        token: message.token,
        version: message.version,
        columnIndex: message.columnIndex,
        message: error && error.message ? error.message : String(error),
      });
    }
  }
};
