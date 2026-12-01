// 只尝试合并被分隔符切开的公式，并以表头列数确认整行结果。
// 文本和字节索引分别提供括号深度及字段的表示方式。
function repairSplitCsvFormulaFields(fields, expectedColumns, { initialDepth, extendDepth, joinFields }) {
  if (!expectedColumns || fields.length <= expectedColumns) return fields;
  const repaired = [];
  let changed = false;

  for (let index = 0; index < fields.length; index += 1) {
    const remainingOutput = expectedColumns - repaired.length;
    if (fields.length - index === remainingOutput) {
      for (let rest = index; rest < fields.length; rest += 1) repaired.push(fields[rest]);
      break;
    }

    const start = index;
    let depth = initialDepth(fields[index]);
    while (depth > 0 && fields.length - index - 1 >= remainingOutput && index + 1 < fields.length) {
      index += 1;
      depth = extendDepth(depth, fields[index]);
    }
    if (depth === 0 && index > start) {
      repaired.push(joinFields(fields, start, index));
      changed = true;
      continue;
    }

    index = start;
    repaired.push(fields[index]);
  }

  return changed && repaired.length === expectedColumns ? repaired : fields;
}
