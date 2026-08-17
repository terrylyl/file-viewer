import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

// 拆分规划决定了导出文件的内容边界，属于正确性的一部分：范围算错就是丢行或重复行。
// src/shared/export-split.js 是纯函数、不碰 DOM，因此直接在 vm 里跑源码。
const context = {};
vm.createContext(context);
vm.runInContext(
  `${readFileSync(new URL("../src/shared/export-split.js", import.meta.url), "utf8")}
  ;globalThis.__EXPORT_SPLIT__ = {
    EXPORT_SPLIT_MAX_PARTS,
    planEvenExportRanges,
    planExportRangesByRowsPerPart,
    planExportRangesByTargetBytes,
    clampExportRanges,
    normalizeExportRanges,
    findExportRangeProblems,
    splitExportRangeAt,
    isSharedExportBoundary,
    moveExportRangeBoundary,
    repairExportRanges,
    summarizeExportRanges,
    resolveExportSplitRanges,
  };`,
  context,
);
const core = context.__EXPORT_SPLIT__;
// vm 里造出来的对象带的是另一个 realm 的 Object.prototype，assert/strict 的 deepEqual
// 会因为原型不是同一个引用而失败。和 csv-path-parity 一样先过一遍 JSON 拿回普通对象。
const plain = (value) => JSON.parse(JSON.stringify(value));
const EXPORT_SPLIT_MAX_PARTS = core.EXPORT_SPLIT_MAX_PARTS;
const planEvenExportRanges = (...args) => plain(core.planEvenExportRanges(...args));
const planExportRangesByRowsPerPart = (...args) => plain(core.planExportRangesByRowsPerPart(...args));
const planExportRangesByTargetBytes = (...args) => plain(core.planExportRangesByTargetBytes(...args));
const clampExportRanges = (...args) => plain(core.clampExportRanges(...args));
const normalizeExportRanges = (...args) => plain(core.normalizeExportRanges(...args));
const findExportRangeProblems = (...args) => plain(core.findExportRangeProblems(...args));
const splitExportRangeAt = (...args) => plain(core.splitExportRangeAt(...args));
const isSharedExportBoundary = (...args) => core.isSharedExportBoundary(...args);
const moveExportRangeBoundary = (...args) => plain(core.moveExportRangeBoundary(...args));
const repairExportRanges = (...args) => plain(core.repairExportRanges(...args));
const summarizeExportRanges = (...args) => plain(core.summarizeExportRanges(...args));
const resolveExportSplitRanges = (...args) => plain(core.resolveExportSplitRanges(...args));

const problemTypes = (ranges, total) => findExportRangeProblems(ranges, total).map((problem) => problem.type).sort();

// 覆盖完整、互不重叠、顺序不乱——每一种规划都必须满足这三条，否则导出会丢行或重复行。
function assertCoversExactly(ranges, total, message) {
  let cursor = 0;
  for (const range of ranges) {
    assert.equal(range.start, cursor + 1, `${message}: 第 ${cursor + 1} 行应当紧接上一份`);
    assert.ok(range.end >= range.start, `${message}: 范围不能倒置`);
    cursor = range.end;
  }
  assert.equal(cursor, total, `${message}: 应当正好覆盖 ${total} 行`);
}

test("even splitting spreads the remainder so the part count is honoured", () => {
  assert.deepEqual(planEvenExportRanges(10, 1), [{ start: 1, end: 10 }]);
  assert.deepEqual(planEvenExportRanges(10, 2), [{ start: 1, end: 5 }, { start: 6, end: 10 }]);
  // 旧的 ceil(total/parts) 切法在这里只会切出 3 份（2,2,1），少给一个文件
  assert.equal(planEvenExportRanges(5, 4).length, 4);
  assert.deepEqual(planEvenExportRanges(5, 4), [
    { start: 1, end: 2 },
    { start: 3, end: 3 },
    { start: 4, end: 4 },
    { start: 5, end: 5 },
  ]);
  for (const [total, parts] of [[10, 3], [100, 7], [7, 7], [1, 1], [999, 13]]) {
    assertCoversExactly(planEvenExportRanges(total, parts), total, `均分 ${total}/${parts}`);
    assert.equal(planEvenExportRanges(total, parts).length, Math.min(parts, total));
  }
});

test("even splitting clamps parts to the row count and rejects absurd part counts", () => {
  // 3 行要 10 份：最多只能切 3 份，不能产出空文件
  assert.equal(planEvenExportRanges(3, 10).length, 3);
  assert.deepEqual(planEvenExportRanges(0, 5), []);
  assert.deepEqual(planEvenExportRanges(10, 0), [{ start: 1, end: 10 }], "份数缺省按 1 份处理");
  assert.deepEqual(
    planEvenExportRanges(EXPORT_SPLIT_MAX_PARTS + 1, EXPORT_SPLIT_MAX_PARTS + 1),
    [],
    "超过份数上限应当返回空，由调用方报错而不是悄悄少切",
  );
});

test("rows-per-part splitting keeps every row and leaves a short tail", () => {
  assert.deepEqual(planExportRangesByRowsPerPart(10, 4), [
    { start: 1, end: 4 },
    { start: 5, end: 8 },
    { start: 9, end: 10 },
  ]);
  assert.deepEqual(planExportRangesByRowsPerPart(8, 4), [{ start: 1, end: 4 }, { start: 5, end: 8 }]);
  for (const [total, size] of [[10, 3], [1000, 250], [7, 1], [5, 99]]) {
    assertCoversExactly(planExportRangesByRowsPerPart(total, size), total, `每份 ${size} 行 / 共 ${total}`);
  }
  assert.deepEqual(planExportRangesByRowsPerPart(10, 0), [], "每份 0 行是无效参数");
  assert.deepEqual(planExportRangesByRowsPerPart(EXPORT_SPLIT_MAX_PARTS + 1, 1), [], "份数超上限返回空");
});

test("target-size splitting converts an average row size into row counts", () => {
  // 平均 100 字节/行、目标 1000 字节 → 每份 10 行
  assert.deepEqual(planExportRangesByTargetBytes(25, 100, 1000), [
    { start: 1, end: 10 },
    { start: 11, end: 20 },
    { start: 21, end: 25 },
  ]);
  // 单行就超过目标大小时退化为每份 1 行，而不是产出 0 行的范围
  assert.deepEqual(planExportRangesByTargetBytes(3, 5000, 1000), [
    { start: 1, end: 1 },
    { start: 2, end: 2 },
    { start: 3, end: 3 },
  ]);
  assert.deepEqual(planExportRangesByTargetBytes(10, 0, 1000), [], "估不出平均行大小时不猜");
  assert.deepEqual(planExportRangesByTargetBytes(10, 100, 0), [], "目标大小为 0 是无效参数");
});

// 自定义范围列表里的"第 N 份"必须就是导出的 _partN。排序会让两者错开，
// 所以自定义模式走 clamp（保序），只有校验和一键修正才排序。
test("clamping keeps the caller's order so part labels match part filenames", () => {
  assert.deepEqual(
    clampExportRanges([{ start: 20, end: 25 }, { start: 1, end: 5 }], 25),
    [{ start: 20, end: 25 }, { start: 1, end: 5 }],
    "clamp 不能重排",
  );
  assert.deepEqual(
    normalizeExportRanges([{ start: 20, end: 25 }, { start: 1, end: 5 }], 25),
    [{ start: 1, end: 5 }, { start: 20, end: 25 }],
    "normalize 才排序",
  );
  assert.deepEqual(clampExportRanges([{ start: 8, end: 4 }], 10), [{ start: 4, end: 8 }], "首尾颠倒仍要纠正");
  assert.deepEqual(clampExportRanges([{ start: 5, end: 99 }], 10), [{ start: 5, end: 10 }], "越界仍要裁剪");
  assert.deepEqual(clampExportRanges([{ start: 30, end: 40 }], 10), [], "整段越界仍要丢弃");
  // 乱序的自定义范围要原样送到导出管线
  assert.deepEqual(
    resolveExportSplitRanges({ mode: "custom", ranges: [{ start: 11, end: 20 }, { start: 1, end: 10 }] }, 20),
    [{ start: 11, end: 20 }, { start: 1, end: 10 }],
  );
});

test("normalizing ranges clamps, reorders and drops junk but keeps overlaps", () => {
  assert.deepEqual(
    normalizeExportRanges([{ start: 5, end: 8 }, { start: 1, end: 3 }], 10),
    [{ start: 1, end: 3 }, { start: 5, end: 8 }],
    "应当按起点排序",
  );
  assert.deepEqual(normalizeExportRanges([{ start: 8, end: 4 }], 10), [{ start: 4, end: 8 }], "首尾颠倒应当纠正");
  assert.deepEqual(normalizeExportRanges([{ start: 5, end: 99 }], 10), [{ start: 5, end: 10 }], "越界应当裁剪");
  assert.deepEqual(normalizeExportRanges([{ start: 20, end: 30 }], 10), [], "整段越界应当丢弃");
  assert.deepEqual(normalizeExportRanges([{ start: "x", end: 3 }], 10), [], "非数字应当丢弃");
  // 导出两段互相重叠的样本是合理需求，规范化不能悄悄合并
  assert.deepEqual(
    normalizeExportRanges([{ start: 1, end: 6 }, { start: 4, end: 9 }], 10),
    [{ start: 1, end: 6 }, { start: 4, end: 9 }],
  );
});

test("range problems name overlaps, gaps, tails and out-of-bounds separately", () => {
  assert.deepEqual(problemTypes([], 10), ["empty"]);
  assert.deepEqual(problemTypes([{ start: 1, end: 10 }], 10), []);
  assert.deepEqual(problemTypes([{ start: 1, end: 6 }, { start: 4, end: 10 }], 10), ["overlap"]);
  assert.deepEqual(problemTypes([{ start: 1, end: 3 }, { start: 7, end: 10 }], 10), ["gap"]);
  assert.deepEqual(problemTypes([{ start: 1, end: 4 }], 10), ["tail"]);
  assert.deepEqual(problemTypes([{ start: 1, end: 99 }], 10), ["out-of-bounds"]);
  // 结束行小于起始行：既是填写错误，纠正后又暴露出前后都没被覆盖
  assert.deepEqual(problemTypes([{ start: 6, end: 2 }], 10), ["gap", "invalid", "tail"]);
  // 起点不是 1 也是空隙
  assert.ok(problemTypes([{ start: 3, end: 10 }], 10).includes("gap"));
});

test("repairing ranges yields a gapless, overlap-free cover", () => {
  assert.deepEqual(repairExportRanges([{ start: 1, end: 6 }, { start: 4, end: 10 }], 10), [
    { start: 1, end: 6 },
    { start: 7, end: 10 },
  ]);
  // 空隙补成独立的一份，而不是把相邻那份撑大
  assert.deepEqual(repairExportRanges([{ start: 1, end: 3 }, { start: 7, end: 10 }], 10), [
    { start: 1, end: 3 },
    { start: 4, end: 6 },
    { start: 7, end: 10 },
  ]);
  assert.deepEqual(repairExportRanges([{ start: 4, end: 6 }], 10), [
    { start: 1, end: 3 },
    { start: 4, end: 6 },
    { start: 7, end: 10 },
  ]);
  assert.deepEqual(repairExportRanges([], 10), [{ start: 1, end: 10 }]);
  for (const messy of [
    [{ start: 1, end: 6 }, { start: 4, end: 10 }],
    [{ start: 9, end: 9 }, { start: 2, end: 5 }],
    [{ start: 1, end: 99 }, { start: 3, end: 4 }],
    [{ start: 5, end: 1 }],
  ]) {
    const repaired = repairExportRanges(messy, 10);
    assertCoversExactly(repaired, 10, `修正 ${JSON.stringify(messy)}`);
    assert.deepEqual(problemTypes(repaired, 10), [], "修正后不应再有任何问题");
  }
});

// 用户报的场景：4000 行拆成 500 + 3500。用范围输入要改两个数字、中途一路报警告，
// 用切点一步就到。这是这个功能最常见的用法，必须一次成功。
test("cutting at a row splits exactly one part and covers everything", () => {
  assert.deepEqual(splitExportRangeAt([{ start: 1, end: 4000 }], 500, 4000), [
    { start: 1, end: 500 },
    { start: 501, end: 4000 },
  ]);
  assertCoversExactly(splitExportRangeAt([{ start: 1, end: 4000 }], 500, 4000), 4000, "4000 切成 500+3500");
  // 只切中的那一份，其余原封不动
  assert.deepEqual(splitExportRangeAt([{ start: 1, end: 10 }, { start: 11, end: 20 }], 15, 20), [
    { start: 1, end: 10 },
    { start: 11, end: 15 },
    { start: 16, end: 20 },
  ]);
  // 连续切两刀：500 / 1500 / 2000
  const once = splitExportRangeAt([{ start: 1, end: 4000 }], 500, 4000);
  const twice = splitExportRangeAt(once, 2000, 4000);
  assert.deepEqual(twice, [{ start: 1, end: 500 }, { start: 501, end: 2000 }, { start: 2001, end: 4000 }]);
  assertCoversExactly(twice, 4000, "切两刀");
});

test("cutting rejects points that are already boundaries or out of range", () => {
  assert.equal(splitExportRangeAt([{ start: 1, end: 10 }], 10, 10), null, "切点是末行等于不切");
  assert.equal(splitExportRangeAt([{ start: 1, end: 10 }], 0, 10), null, "行号必须 ≥ 1");
  assert.equal(splitExportRangeAt([{ start: 1, end: 10 }], 10, 10), null, "行号必须 < 总行数");
  assert.equal(splitExportRangeAt([{ start: 1, end: 5 }], 7, 10), null, "切点不在任何范围内");
  assert.equal(splitExportRangeAt([{ start: 1, end: 5 }, { start: 6, end: 10 }], 5, 10), null, "已是分界线");
  assert.equal(splitExportRangeAt([], 5, 10), null, "没有范围可切");
  assert.equal(splitExportRangeAt([{ start: 1, end: 10 }], "abc", 10), null, "非数字");
});

// 改边界时相邻那份要跟着走，否则用户得改两个数字，中间态还一路报空隙。
test("moving a boundary drags the contiguous neighbour along", () => {
  const contiguous = [{ start: 1, end: 2000 }, { start: 2001, end: 4000 }];
  assert.deepEqual(moveExportRangeBoundary(contiguous, 0, "end", 500, 4000), [
    { start: 1, end: 500 },
    { start: 501, end: 4000 },
  ], "改前一份的结束行，后一份的起点跟上");
  assert.deepEqual(moveExportRangeBoundary(contiguous, 1, "start", 3001, 4000), [
    { start: 1, end: 3000 },
    { start: 3001, end: 4000 },
  ], "改后一份的起始行，前一份的终点跟上");
});

// 这是浏览器里实测出来的 bug：清空输入框会把 end 变成 0，如果每次按键都重新判定
// 相邻性，第一次按键后就会认为两份本来不相邻，联动静默失效——1~500 改成 1~800 时
// 后一份还留在 501，凭空多出 300 行重叠。相邻性必须在编辑开始时定好并沿用。
test("boundary linking survives the empty intermediate state while typing", () => {
  const total = 4000;
  let ranges = [{ start: 1, end: 500 }, { start: 501, end: 4000 }];
  // 编辑开始时判定一次，整个输入过程沿用
  const linked = isSharedExportBoundary(ranges, 0, "end");
  assert.equal(linked, true);
  for (const keystroke of ["", "8", "80", "800"]) {
    ranges = moveExportRangeBoundary(ranges, 0, "end", keystroke, total, { linked });
  }
  assert.deepEqual(ranges, [{ start: 1, end: 800 }, { start: 801, end: 4000 }]);
  assertCoversExactly(ranges, total, "逐键改到 800");
  assert.deepEqual(problemTypes(ranges, total), [], "不该凭空产生重叠或空隙");

  // 每次按键重新推导（linked 缺省）就会复现那个 bug——钉住它，防止回退
  let naive = [{ start: 1, end: 500 }, { start: 501, end: 4000 }];
  for (const keystroke of ["", "8", "80", "800"]) {
    naive = moveExportRangeBoundary(naive, 0, "end", keystroke, total);
  }
  assert.deepEqual(naive, [{ start: 1, end: 800 }, { start: 501, end: 4000 }]);
  assert.deepEqual(problemTypes(naive, total), ["overlap"]);
});

test("shared boundaries are recognised only when the parts truly touch", () => {
  const touching = [{ start: 1, end: 500 }, { start: 501, end: 4000 }];
  assert.equal(isSharedExportBoundary(touching, 0, "end"), true);
  assert.equal(isSharedExportBoundary(touching, 1, "start"), true);
  assert.equal(isSharedExportBoundary(touching, 0, "start"), false, "第一份没有前邻居");
  assert.equal(isSharedExportBoundary(touching, 1, "end"), false, "最后一份没有后邻居");
  assert.equal(isSharedExportBoundary([{ start: 1, end: 100 }, { start: 200, end: 400 }], 0, "end"), false, "有空隙就不是共用边界");
  assert.equal(isSharedExportBoundary([{ start: 1, end: 300 }, { start: 200, end: 400 }], 0, "end"), false, "重叠也不是共用边界");
  assert.equal(isSharedExportBoundary([], 0, "end"), false);
});

test("boundary moves leave deliberate gaps, overlaps and mid-typing states alone", () => {
  // 故意留的空隙不该被联动填掉
  const gapped = [{ start: 1, end: 100 }, { start: 200, end: 400 }];
  assert.deepEqual(moveExportRangeBoundary(gapped, 0, "end", 50, 400), [
    { start: 1, end: 50 },
    { start: 200, end: 400 },
  ]);
  // 故意留的重叠同样不动
  const overlapped = [{ start: 1, end: 300 }, { start: 200, end: 400 }];
  assert.deepEqual(moveExportRangeBoundary(overlapped, 0, "end", 250, 400), [
    { start: 1, end: 250 },
    { start: 200, end: 400 },
  ]);
  // 正在敲键：输入框清空（Number("") === 0）时只落当前格，不能把邻居挤坏
  assert.deepEqual(moveExportRangeBoundary([{ start: 1, end: 2000 }, { start: 2001, end: 4000 }], 0, "end", "", 4000), [
    { start: 1, end: 0 },
    { start: 2001, end: 4000 },
  ]);
  // 联动会把邻居挤成空范围时，只改当前这一份，交给校验提示
  assert.deepEqual(moveExportRangeBoundary([{ start: 1, end: 10 }, { start: 11, end: 12 }], 0, "end", 12, 20), [
    { start: 1, end: 12 },
    { start: 11, end: 12 },
  ]);
  assert.deepEqual(moveExportRangeBoundary([{ start: 1, end: 10 }], 5, "end", 3, 10), [{ start: 1, end: 10 }], "下标不存在时原样返回");
});

test("summaries report part count and covered rows including overlaps", () => {
  assert.deepEqual(summarizeExportRanges([{ start: 1, end: 4 }, { start: 5, end: 10 }]), {
    partCount: 2,
    coveredRows: 10,
  });
  assert.deepEqual(summarizeExportRanges([]), { partCount: 0, coveredRows: 0 });
  // 重叠时 coveredRows 是各份行数之和，会大于总行数——这正是要让用户看见的信号
  assert.deepEqual(summarizeExportRanges([{ start: 1, end: 6 }, { start: 4, end: 10 }]), {
    partCount: 2,
    coveredRows: 13,
  });
});

test("the split entry point dispatches on mode and defaults to a single part", () => {
  assert.deepEqual(resolveExportSplitRanges({ mode: "none" }, 10), [{ start: 1, end: 10 }]);
  assert.deepEqual(resolveExportSplitRanges({ mode: "count", partCount: 2 }, 10), [
    { start: 1, end: 5 },
    { start: 6, end: 10 },
  ]);
  assert.deepEqual(resolveExportSplitRanges({ mode: "rows", rowsPerPart: 4 }, 10), [
    { start: 1, end: 4 },
    { start: 5, end: 8 },
    { start: 9, end: 10 },
  ]);
  assert.deepEqual(resolveExportSplitRanges({ mode: "size", averageRowBytes: 100, targetBytes: 500 }, 10), [
    { start: 1, end: 5 },
    { start: 6, end: 10 },
  ]);
  assert.deepEqual(
    resolveExportSplitRanges({ mode: "custom", ranges: [{ start: 3, end: 99 }] }, 10),
    [{ start: 3, end: 10 }],
  );
  assert.deepEqual(resolveExportSplitRanges({ mode: "打字错误" }, 10), [{ start: 1, end: 10 }], "未知模式按不拆分处理");
  assert.deepEqual(resolveExportSplitRanges({ mode: "count", partCount: 3 }, 0), [], "没有行时切不出任何范围");
});
