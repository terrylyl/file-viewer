function updateFileStats() {
  els.fileStats.innerHTML = "";
  if (!state.file) return;
  const issueCount =
    state.issues.inconsistentRows.length +
    state.issues.sparseRows.length +
    state.issues.longFields.length +
    (state.issues.duplicateColumns || []).length;
  const stats = [
    state.file.name,
    formatBytes(state.file.size),
    `${state.rows.length.toLocaleString()} 行 × ${state.headers.length.toLocaleString()} 列`,
    state.file.encoding,
    state.file.kind === "CSV" ? delimiterLabel(state.file.delimiter) : state.file.delimiter,
    state.file.sheetCount ? `${state.file.sheetCount} sheets` : "",
    `${state.file.parseMs} ms`,
    `${issueCount.toLocaleString()} 个异常`,
    // 静默丢记录比直接报错更危险：跳过了多少必须常驻显示，状态栏会被后续消息冲掉。
    state.file.skippedElements ? `跳过 ${state.file.skippedElements.toLocaleString()} 项非对象元素` : "",
  ].filter(Boolean);
  if ((state.issues.duplicateColumns || []).length) {
    stats.push(`重复列名 ${(state.issues.duplicateColumns || []).length}`);
  }
  const summary = document.createElement("span");
  summary.className = `file-summary${issueCount ? " warning" : ""}`;
  summary.textContent = stats.join(" · ");
  summary.title = summary.textContent;
  els.fileStats.appendChild(summary);
}

function refreshIssuesAfterCellEdits(rowIndexes) {
  const touchedRows = new Set([...rowIndexes].filter((rowIndex) => Number.isInteger(rowIndex) && rowIndex >= 0));
  const keepUntouchedRowIssue = (issue) => !touchedRows.has((issue.rowNumber || 0) - 2);
  state.issues = {
    duplicateColumns: detectDuplicateHeaderIssues(state.headers),
    inconsistentRows: (state.issues.inconsistentRows || []).filter(keepUntouchedRowIssue),
    sparseRows: (state.issues.sparseRows || []).filter(keepUntouchedRowIssue),
    longFields: (state.issues.longFields || []).filter(keepUntouchedRowIssue),
  };
  [...touchedRows]
    .sort((left, right) => left - right)
    .forEach((rowIndex) => appendRowIssues(state.issues, state.headers, state.rows[rowIndex], rowIndex));
}
