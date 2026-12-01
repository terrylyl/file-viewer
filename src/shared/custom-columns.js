function evaluateCustomColumn(definition, rowIndex, getValue) {
  if (definition.type === "add-concatenated") {
    const fence = "```";
    return definition.items.map(({ columnIndex, alias }) => {
      const label = alias || `Column ${columnIndex + 1}`;
      return `# ${label}\n${fence}markdown\n${getValue(columnIndex) ?? ""}\n${fence}`;
    }).join("\n\n");
  }
  if (definition.type !== "add-derived") return "";
  if (definition.mode === "sequence") return String(rowIndex + 1);
  if (definition.mode === "copy") return String(getValue(definition.sourceColumnIndex) ?? "");
  if (definition.mode === "constant") return String(definition.constantValue ?? "");
  return "";
}

function getCustomColumnSources(definition) {
  if (definition?.type === "add-concatenated") return definition.items.map(({ columnIndex }) => columnIndex);
  if (definition?.type === "add-derived" && definition.mode === "copy" && definition.sourceColumnIndex >= 0) {
    return [definition.sourceColumnIndex];
  }
  return [];
}

function getDependentCustomColumns(definitions, sourceColumns) {
  // 列只能引用先于它创建的列。登记和删除后仍按列号顺序迭代。
  const affected = new Set(sourceColumns);
  const dependent = [];
  for (const [columnIndex, definition] of definitions) {
    if (!getCustomColumnSources(definition).some((source) => affected.has(source))) continue;
    affected.add(columnIndex);
    dependent.push(columnIndex);
  }
  return dependent;
}

function reindexCustomColumns(definitions, removedColumnIndex) {
  const next = new Map();
  const reindex = (index) => index > removedColumnIndex ? index - 1 : index;
  for (const [columnIndex, definition] of definitions) {
    if (columnIndex === removedColumnIndex) continue;
    if (getCustomColumnSources(definition).includes(removedColumnIndex)) throw new Error("该列仍有派生列引用");
    const updated = definition.type === "add-concatenated"
      ? { ...definition, items: definition.items.map((item) => ({ ...item, columnIndex: reindex(item.columnIndex) })) }
      : { ...definition, sourceColumnIndex: reindex(definition.sourceColumnIndex) };
    next.set(reindex(columnIndex), updated);
  }
  return next;
}
