function isRowIndexProperty(property) {
  if (typeof property !== "string" || property === "") return false;
  const index = Number(property);
  return Number.isInteger(index) && index >= 0 && String(index) === property;
}

function createRowChunks(rows, chunkSize = ROW_CHUNK_SIZE) {
  const chunks = [];
  for (let index = 0; index < rows.length; index += chunkSize) {
    chunks.push(rows.slice(index, index + chunkSize));
  }
  return chunks;
}

function getRowFromChunks(chunks, index, chunkSize = ROW_CHUNK_SIZE) {
  if (!Number.isInteger(index) || index < 0) return undefined;
  const chunk = chunks[Math.floor(index / chunkSize)];
  return chunk ? chunk[index % chunkSize] : undefined;
}

function createChunkedRows(rows, chunkSize = ROW_CHUNK_SIZE) {
  const chunks = createRowChunks(rows, chunkSize);
  const target = {
    __chunks: chunks,
    __chunkSize: chunkSize,
    __rowCount: rows.length,
  };
  let proxy;
  proxy = new Proxy(target, {
    get(store, property) {
      if (property === "length") return store.__rowCount;
      if (property === "forEach") {
        return (callback, thisArg) => {
          let rowIndex = 0;
          for (const chunk of store.__chunks) {
            for (const row of chunk) {
              callback.call(thisArg, row, rowIndex, proxy);
              rowIndex += 1;
            }
          }
        };
      }
      if (property === Symbol.iterator) {
        return function* iterateRows() {
          for (const chunk of store.__chunks) {
            for (const row of chunk) yield row;
          }
        };
      }
      if (isRowIndexProperty(property)) return getRowFromChunks(store.__chunks, Number(property), store.__chunkSize);
      return store[property];
    },
    set(store, property, value) {
      if (!isRowIndexProperty(property)) {
        store[property] = value;
        return true;
      }
      const index = Number(property);
      const chunkIndex = Math.floor(index / store.__chunkSize);
      const offset = index % store.__chunkSize;
      while (store.__chunks.length <= chunkIndex) store.__chunks.push([]);
      store.__chunks[chunkIndex][offset] = value;
      store.__rowCount = Math.max(store.__rowCount, index + 1);
      return true;
    },
  });
  return proxy;
}

function createLargeRows(rowCount) {
  const target = { __rowCount: rowCount };
  return new Proxy(target, {
    get(store, property) {
      if (property === "length") return store.__rowCount;
      if (isRowIndexProperty(property)) return state.largeData?.rowCache.get(Number(property));
      return store[property];
    },
  });
}

function isLargeDataMode() {
  return Boolean(state.largeData && state.largeDataWorker);
}

function getDataRow(rowIndex) {
  return isLargeDataMode() ? state.largeData.rowCache.get(rowIndex) : state.rows[rowIndex];
}

function hasDataRowIndex(rowIndex) {
  return Number.isInteger(rowIndex) && rowIndex >= 0 && rowIndex < state.rows.length;
}

function getDisplayRow(rowIndex) {
  if (!isLargeDataMode()) return getDataRow(rowIndex);
  const fullRow = state.largeData.rowCache.get(rowIndex);
  if (fullRow) return fullRow;
  return state.largeData.previewCache.get(rowIndex)?.row;
}

function getDataCellValue(rowIndex, columnIndex) {
  if (isLargeDataMode() && state.largeData.editedValues.has(getCellKey(rowIndex, columnIndex))) {
    return state.largeData.editedValues.get(getCellKey(rowIndex, columnIndex));
  }
  const row = getDataRow(rowIndex);
  if (row) return row[columnIndex] == null ? "" : String(row[columnIndex]);
  if (!isLargeDataMode()) return undefined;
  return state.largeData.cellCache.get(getCellKey(rowIndex, columnIndex))?.value;
}

async function readDataCellValues(cells) {
  const loadToken = state.loadToken;
  const cellVersions = state.cellVersions;
  const versions = cells.map(({ rowIndex, columnIndex }) => getCellVersion(rowIndex, columnIndex));
  const values = [];
  for (const { rowIndex, columnIndex } of cells) {
    const value = isLargeDataMode()
      ? (await requestLargeCell(rowIndex, columnIndex))?.value
      : getDataCellValue(rowIndex, columnIndex);
    if (!isCurrentLoad(loadToken) || cellVersions !== state.cellVersions) return null;
    values.push(String(value ?? ""));
  }
  return cells.some((cell, index) => getCellVersion(cell.rowIndex, cell.columnIndex) !== versions[index])
    ? null
    : values;
}
