const visibleRows = (() => {
  let indices = [];
  let indexed = false;
  let positions = new Map();

  function replace(nextIndices, useIndexedStorage) {
    indices = nextIndices && typeof nextIndices.length === "number" ? nextIndices : [];
    indexed = useIndexedStorage;
    positions = new Map();
    if (!indexed) indices.forEach((rowIndex, position) => positions.set(rowIndex, position));
  }

  function positionOf(rowIndex) {
    const cached = positions.get(rowIndex);
    if (cached !== undefined) return cached;
    if (!indexed) return -1;
    // 索引视图可能有数百万行，只记忆选区、焦点等少量按行号发起的查询。
    const position = indices.indexOf(rowIndex);
    positions.set(rowIndex, position);
    return position;
  }

  return Object.freeze({
    replace,
    positionOf,
    get length() { return indices.length; },
    at(position) { return indices[position]; },
    slice(start, end) { return indices.slice(start, end); },
    [Symbol.iterator]() { return indices[Symbol.iterator](); },
  });
})();
