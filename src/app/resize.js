function startResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const column = Number(event.currentTarget.dataset.column);
  event.currentTarget.setPointerCapture(event.pointerId);
  state.resize = {
    column,
    startX: event.clientX,
    startWidth: state.columnWidths[column] || DEFAULT_COL_WIDTH,
    pointerId: event.pointerId,
    handle: event.currentTarget,
  };
  document.body.style.cursor = "col-resize";
}

function getModalSplitBounds() {
  const width = els.modalViewer.getBoundingClientRect().width;
  return {
    min: MIN_MODAL_PANE_WIDTH,
    max: Math.max(MIN_MODAL_PANE_WIDTH, width - MIN_MODAL_PANE_WIDTH - 7),
  };
}

function setModalSourcePaneWidth(width) {
  const bounds = getModalSplitBounds();
  const nextWidth = Math.max(bounds.min, Math.min(bounds.max, width));
  els.modalViewer.style.setProperty("--modal-source-width", `${nextWidth}px`);
}

function startModalSplitResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  if (window.matchMedia(LAYOUT_QUERIES.narrow).matches) return;
  event.currentTarget.setPointerCapture(event.pointerId);
  state.modalSplitResize = {
    startX: event.clientX,
    startWidth: els.modalContent.getBoundingClientRect().width,
    pointerId: event.pointerId,
    handle: event.currentTarget,
  };
  document.body.style.cursor = "col-resize";
}

function nudgeModalSplit(delta) {
  if (!state.modalCell || window.matchMedia(LAYOUT_QUERIES.narrow).matches) return;
  const currentWidth = els.modalContent.getBoundingClientRect().width;
  setModalSourcePaneWidth(currentWidth + delta);
}

function getModalResizeBounds() {
  const maxWidth = Math.max(320, window.innerWidth - MODAL_VIEWPORT_MARGIN);
  const maxHeight = Math.max(320, window.innerHeight - MODAL_VIEWPORT_MARGIN);
  return {
    minWidth: Math.min(MIN_MODAL_WIDTH, maxWidth),
    minHeight: Math.min(MIN_MODAL_HEIGHT, maxHeight),
    maxWidth,
    maxHeight,
  };
}

function setModalSize(width, height) {
  const bounds = getModalResizeBounds();
  const nextWidth = Math.max(bounds.minWidth, Math.min(bounds.maxWidth, width));
  const nextHeight = Math.max(bounds.minHeight, Math.min(bounds.maxHeight, height));
  els.modalBackdrop.querySelector(".modal").style.setProperty("--modal-width", `${nextWidth}px`);
  els.modalBackdrop.querySelector(".modal").style.setProperty("--modal-height", `${nextHeight}px`);
}

function startModalResize(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = els.modalBackdrop.querySelector(".modal").getBoundingClientRect();
  event.currentTarget.setPointerCapture(event.pointerId);
  state.modalResize = {
    startX: event.clientX,
    startY: event.clientY,
    startWidth: rect.width,
    startHeight: rect.height,
    pointerId: event.pointerId,
    handle: event.currentTarget,
  };
  document.body.style.cursor = "nwse-resize";
}

function nudgeModalSize(widthDelta, heightDelta) {
  if (!state.modalCell) return;
  const rect = els.modalBackdrop.querySelector(".modal").getBoundingClientRect();
  setModalSize(rect.width + widthDelta, rect.height + heightDelta);
}

function getDetailPanelWidthBounds() {
  const availableWidth = els.mainLayout.clientWidth || window.innerWidth;
  return {
    minWidth: MIN_DETAIL_PANEL_WIDTH,
    maxWidth: Math.max(MIN_DETAIL_PANEL_WIDTH, Math.min(MAX_DETAIL_PANEL_WIDTH, availableWidth - 360)),
  };
}

function getConfiguredDetailPanelWidth() {
  const configured = Number.parseFloat(els.mainLayout.style.getPropertyValue("--detail-width"));
  if (Number.isFinite(configured)) return configured;
  const rendered = els.detailPanel.getBoundingClientRect().width;
  return rendered > 42 ? rendered : 380;
}

function setDetailPanelWidth(width, options = {}) {
  const bounds = getDetailPanelWidthBounds();
  const nextWidth = Math.round(Math.max(bounds.minWidth, Math.min(bounds.maxWidth, Number(width) || 380)));
  els.mainLayout.style.setProperty("--detail-width", `${nextWidth}px`);
  els.detailResizeHandle.setAttribute("aria-valuemin", String(bounds.minWidth));
  els.detailResizeHandle.setAttribute("aria-valuemax", String(bounds.maxWidth));
  els.detailResizeHandle.setAttribute("aria-valuenow", String(nextWidth));
  if (options.persist) {
    try {
      localStorage.setItem(DETAIL_PANEL_WIDTH_STORAGE_KEY, String(nextWidth));
    } catch {
      // localStorage can be unavailable in private or restricted contexts.
    }
  }
  return nextWidth;
}

function loadDetailPanelWidth() {
  let savedWidth = 380;
  try {
    savedWidth = Number(localStorage.getItem(DETAIL_PANEL_WIDTH_STORAGE_KEY)) || 380;
  } catch {
    // Use the default width when localStorage is unavailable.
  }
  setDetailPanelWidth(savedWidth);
}

function startDetailResize(event) {
  if (event.button !== 0 || window.matchMedia(LAYOUT_QUERIES.narrow).matches) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  state.detailResize = {
    startX: event.clientX,
    startWidth: getConfiguredDetailPanelWidth(),
    pointerId: event.pointerId,
    handle: event.currentTarget,
  };
  document.body.classList.add("detail-resizing");
  document.body.style.cursor = "col-resize";
}

function nudgeDetailPanelWidth(delta) {
  setDetailPanelWidth(getConfiguredDetailPanelWidth() + delta, { persist: true });
}

function getActiveResize() {
  return state.resize || state.modalSplitResize || state.modalResize || state.detailResize;
}

function applyPendingResize() {
  state.resizeFrame = 0;
  const point = state.pendingResizePoint;
  state.pendingResizePoint = null;
  if (!point) return;

  if (state.resize) {
    const delta = point.clientX - state.resize.startX;
    state.columnWidths[state.resize.column] = Math.max(
      MIN_COL_WIDTH,
      Math.min(MAX_COL_WIDTH, state.resize.startWidth + delta),
    );
    const headerCell = els.headerRow.querySelector(`.header-cell[data-column="${state.resize.column}"]`);
    if (headerCell) headerCell.style.flex = `0 0 ${state.columnWidths[state.resize.column]}px`;
    els.headerRow.style.width = `${getTotalWidth()}px`;
    renderRowsOnly();
  }
  if (state.modalSplitResize) {
    const delta = point.clientX - state.modalSplitResize.startX;
    setModalSourcePaneWidth(state.modalSplitResize.startWidth + delta);
  }
  if (state.modalResize) {
    const deltaX = point.clientX - state.modalResize.startX;
    const deltaY = point.clientY - state.modalResize.startY;
    setModalSize(state.modalResize.startWidth + deltaX, state.modalResize.startHeight + deltaY);
  }
  if (state.detailResize) {
    const delta = state.detailResize.startX - point.clientX;
    setDetailPanelWidth(state.detailResize.startWidth + delta);
  }
}

function onResizeMove(event) {
  const activeResize = getActiveResize();
  if (!activeResize || event.pointerId !== activeResize.pointerId) return;
  state.pendingResizePoint = { clientX: event.clientX, clientY: event.clientY };
  if (!state.resizeFrame) state.resizeFrame = requestAnimationFrame(applyPendingResize);
}

function stopResize(event) {
  const activeResize = getActiveResize();
  if (!activeResize) return;
  if (event?.pointerId != null && event.pointerId !== activeResize.pointerId) return;
  if (event?.type === "pointerup") {
    state.pendingResizePoint = { clientX: event.clientX, clientY: event.clientY };
  }
  if (state.resizeFrame) {
    cancelAnimationFrame(state.resizeFrame);
    applyPendingResize();
  } else if (state.pendingResizePoint) {
    applyPendingResize();
  }
  const hadDetailResize = Boolean(state.detailResize);
  if (activeResize.handle?.hasPointerCapture?.(activeResize.pointerId)) {
    activeResize.handle.releasePointerCapture(activeResize.pointerId);
  }
  state.resize = null;
  state.modalSplitResize = null;
  state.modalResize = null;
  state.detailResize = null;
  state.pendingResizePoint = null;
  // resize 手柄在 modal 内部，遮罩的关闭判据认 pointerdown 落点，
  // 拖到遮罩上松手不会再被当成"点了遮罩"，不需要额外抑制这次 click。
  if (hadDetailResize) setDetailPanelWidth(getConfiguredDetailPanelWidth(), { persist: true });
  document.body.classList.remove("detail-resizing");
  document.body.style.cursor = "";
}
