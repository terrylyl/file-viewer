// 导出拆分的范围规划。所有行号都是**当前视图内的序号**（1 起、含两端），与行筛选
// 的 range 口径一致：导出的本来就是筛选排序后的视图，源文件行号在这里没有意义。
//
// 这里全是纯函数，不碰 DOM、不读 state。拆分决定了导出文件的内容边界，属于正确性
// 的一部分，必须能脱离浏览器单独测。

const EXPORT_SPLIT_MODES = ["none", "count", "rows", "size", "custom"];
// 份数上限。"每份 1 行"或"每份 1 KB"这类参数会要求上百万个文件，既写不完也没有
// 意义；超过上限的规划直接返回空，由调用方给出明确报错，而不是悄悄少切几份。
const EXPORT_SPLIT_MAX_PARTS = 500;

function toExportRowCount(value) {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) && count > 0 ? count : 0;
}

// 把一段连续行按份数均分。余数摊到前面几份，份数才真正等于用户要的数量：
// 旧的 `ceil(total / parts)` 切法在 5 行拆 4 份时只会切出 3 份。
function planEvenExportRanges(totalRows, partCount) {
  const total = toExportRowCount(totalRows);
  const requested = toExportRowCount(partCount) || 1;
  if (!total) return [];
  const parts = Math.min(requested, total);
  if (parts > EXPORT_SPLIT_MAX_PARTS) return [];
  const ranges = [];
  const base = Math.floor(total / parts);
  const remainder = total % parts;
  let start = 1;
  for (let index = 0; index < parts; index += 1) {
    const size = base + (index < remainder ? 1 : 0);
    ranges.push({ start, end: start + size - 1 });
    start += size;
  }
  return ranges;
}

function planExportRangesByRowsPerPart(totalRows, rowsPerPart) {
  const total = toExportRowCount(totalRows);
  const size = toExportRowCount(rowsPerPart);
  if (!total || !size) return [];
  if (Math.ceil(total / size) > EXPORT_SPLIT_MAX_PARTS) return [];
  const ranges = [];
  for (let start = 1; start <= total; start += size) {
    ranges.push({ start, end: Math.min(total, start + size - 1) });
  }
  return ranges;
}

// averageRowBytes 由调用方估算（大文件模式用 文件大小/行数，内存模式采样若干行）。
// 估算值只决定每份多少行，切出来的边界仍然是精确的行号。
function planExportRangesByTargetBytes(totalRows, averageRowBytes, targetBytes) {
  const average = Number(averageRowBytes);
  const target = Number(targetBytes);
  if (!Number.isFinite(average) || average <= 0) return [];
  if (!Number.isFinite(target) || target <= 0) return [];
  return planExportRangesByRowsPerPart(totalRows, Math.max(1, Math.floor(target / average)));
}

// 越界裁剪、首尾颠倒纠正、丢掉空范围，**保持调用方给的顺序**。
// 自定义范围要用这个：列表里的"第 N 份"必须和导出的 _partN 是同一份，
// 排序会让两者错开。**不合并重叠**：导出两段互相重叠的样本是合理需求。
function clampExportRanges(ranges, totalRows) {
  const total = toExportRowCount(totalRows);
  if (!total) return [];
  const clamped = [];
  for (const range of ranges || []) {
    const rawStart = Math.floor(Number(range?.start));
    const rawEnd = Math.floor(Number(range?.end));
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(1, Math.min(rawStart, rawEnd));
    const end = Math.min(total, Math.max(rawStart, rawEnd));
    if (start > total || end < 1 || end < start) continue;
    clamped.push({ start, end });
  }
  return clamped;
}

// 裁剪后再按起点排序。空隙/重叠检测和一键修正需要有序输入。
function normalizeExportRanges(ranges, totalRows) {
  return clampExportRanges(ranges, totalRows)
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

// 在**未经裁剪**的范围上做检查，越界这类问题才报得出来。
function findExportRangeProblems(ranges, totalRows) {
  const total = toExportRowCount(totalRows);
  const problems = [];
  const list = Array.isArray(ranges) ? ranges : [];
  if (!list.length) {
    problems.push({ type: "empty", detail: "还没有任何拆分范围" });
    return problems;
  }

  const invalid = list.filter((range) => {
    const start = Math.floor(Number(range?.start));
    const end = Math.floor(Number(range?.end));
    return !Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start;
  }).length;
  if (invalid) problems.push({ type: "invalid", detail: `${invalid} 个范围填写不完整或结束行小于起始行` });

  const outOfBounds = list.filter((range) => Math.floor(Number(range?.end)) > total).length;
  if (outOfBounds) {
    problems.push({ type: "out-of-bounds", detail: `${outOfBounds} 个范围超出当前视图的 ${total.toLocaleString()} 行` });
  }

  if (list.length > EXPORT_SPLIT_MAX_PARTS) {
    problems.push({ type: "too-many", detail: `份数 ${list.length.toLocaleString()} 超过上限 ${EXPORT_SPLIT_MAX_PARTS}` });
  }

  const sorted = normalizeExportRanges(list, total);
  let overlaps = 0;
  let gaps = 0;
  let cursor = 0;
  for (const range of sorted) {
    if (range.start <= cursor) overlaps += 1;
    else if (range.start > cursor + 1) gaps += 1;
    cursor = Math.max(cursor, range.end);
  }
  if (overlaps) problems.push({ type: "overlap", detail: `${overlaps} 处范围与前一段重叠` });
  if (gaps) problems.push({ type: "gap", detail: `${gaps} 处行号空隙不会被导出` });
  if (cursor > 0 && cursor < total) {
    problems.push({ type: "tail", detail: `第 ${(cursor + 1).toLocaleString()}～${total.toLocaleString()} 行没有包含在任何范围里` });
  }
  return problems;
}

// 一键修正：裁掉越界、去掉重叠、把空隙补成独立的一份。修完的结果覆盖完整、
// 互不重叠——这是"把整个视图切成若干份"这个意图的规范形式。
function repairExportRanges(ranges, totalRows) {
  const total = toExportRowCount(totalRows);
  if (!total) return [];
  const sorted = normalizeExportRanges(ranges, total);
  if (!sorted.length) return [{ start: 1, end: total }];
  const repaired = [];
  let cursor = 0;
  for (const range of sorted) {
    const start = Math.max(range.start, cursor + 1);
    if (start > range.end) continue;
    // 空隙补成自己的一份，而不是悄悄把相邻那份撑大
    if (start > cursor + 1) repaired.push({ start: cursor + 1, end: start - 1 });
    repaired.push({ start, end: range.end });
    cursor = range.end;
  }
  if (cursor < total) repaired.push({ start: cursor + 1, end: total });
  return repaired;
}

// 在第 afterRow 行之后切分：把包含该行的那一份切成两份，其余不动。
// "把 4000 行拆成 500 + 3500"就是「在第 500 行后切分」，比手工改两个边界可靠得多。
// 切点已经是某一份的边界（或落在范围之外）时返回 null，由调用方给出说明。
function splitExportRangeAt(ranges, afterRow, totalRows) {
  const total = toExportRowCount(totalRows);
  const cut = Math.floor(Number(afterRow));
  if (!total || !Number.isFinite(cut) || cut < 1 || cut >= total) return null;
  const list = clampExportRanges(ranges, total);
  const index = list.findIndex((range) => cut >= range.start && cut < range.end);
  if (index < 0) return null;
  const target = list[index];
  return [
    ...list.slice(0, index),
    { start: target.start, end: cut },
    { start: cut + 1, end: target.end },
    ...list.slice(index + 1),
  ];
}

// 这条边界是不是两份共用的（严格相邻）。**必须在编辑开始时判断一次**：
// 输入框清空的中间态会把 end 变成 0，之后每次按键都会误判成"本来就不相邻"，
// 联动因此静默失效——把 1~500 改成 1~800 时后一份还留在 501，凭空多出重叠。
function isSharedExportBoundary(ranges, index, edge) {
  const list = ranges || [];
  const target = list[index];
  if (!target) return false;
  if (edge === "end") {
    const neighbour = list[index + 1];
    return Boolean(neighbour) && Number(target.end) + 1 === Number(neighbour.start);
  }
  const neighbour = list[index - 1];
  return Boolean(neighbour) && Number(neighbour.end) + 1 === Number(target.start);
}

// 改一份的边界时，原本紧挨着它的那一份跟着走。用户改的是"那条分界线"，
// 不是两个独立的数字——分开编辑会让中间态一直报空隙，还得记得改第二个。
// options.linked 由调用方在编辑开始时用 isSharedExportBoundary 定好；缺省时
// 按当前状态推导（一次性调用够用）。故意留的空隙和重叠不碰。
// 联动不能把邻居挤成空范围，挤不动就只改当前这一份，交给校验去提示。
function moveExportRangeBoundary(ranges, index, edge, value, totalRows, options = {}) {
  const total = toExportRowCount(totalRows);
  const list = (ranges || []).map((range) => ({ start: Number(range.start), end: Number(range.end) }));
  const target = list[index];
  if (!target) return list;
  const parsed = Math.floor(Number(value));
  const next = Number.isFinite(parsed) ? parsed : 0;
  const linked = options.linked === undefined
    ? isSharedExportBoundary(list, index, edge)
    : Boolean(options.linked);
  // 正在敲键的中间态（清空、越界）不动邻居，只落当前这一格
  const sane = next >= 1 && next <= total;

  if (edge === "end") {
    target.end = next;
    const neighbour = list[index + 1];
    if (linked && sane && neighbour && next + 1 <= neighbour.end) neighbour.start = next + 1;
    return list;
  }

  target.start = next;
  const neighbour = list[index - 1];
  if (linked && sane && neighbour && next - 1 >= neighbour.start) neighbour.end = next - 1;
  return list;
}

function summarizeExportRanges(ranges) {
  const list = Array.isArray(ranges) ? ranges : [];
  let coveredRows = 0;
  for (const range of list) coveredRows += Math.max(0, range.end - range.start + 1);
  return { partCount: list.length, coveredRows };
}

// 统一入口：按 plan.mode 产出最终范围。plan 里未用到的字段可以缺省。
function resolveExportSplitRanges(plan, totalRows) {
  const total = toExportRowCount(totalRows);
  if (!total) return [];
  const mode = EXPORT_SPLIT_MODES.includes(plan?.mode) ? plan.mode : "none";
  if (mode === "count") return planEvenExportRanges(total, plan.partCount);
  if (mode === "rows") return planExportRangesByRowsPerPart(total, plan.rowsPerPart);
  if (mode === "size") return planExportRangesByTargetBytes(total, plan.averageRowBytes, plan.targetBytes);
  // 自定义范围保持用户排的顺序，"第 N 份"才对得上 _partN
  if (mode === "custom") return clampExportRanges(plan.ranges, total);
  return [{ start: 1, end: total }];
}
