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
