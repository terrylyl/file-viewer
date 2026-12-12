function trapManagedDialogFocus(event) {
  if (event.key !== "Tab") return;
  const backdrop = getOpenManagedDialog();
  if (!backdrop) return;
  const focusable = [...backdrop.querySelectorAll(
    'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => element.getClientRects().length);
  if (!focusable.length) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function closeAddColumnPopover() {
  els.addColumnPopover.classList.remove("open");
  els.addColumnButton.setAttribute("aria-expanded", "false");
}

function setConcatenateValidation(errors = []) {
  els.concatenateValidationStatus.textContent = errors.join("\n");
}

let concatenatePopoverResizeObserver;

function positionConcatenateColumnPopover() {
  if (!els.concatenateColumnPopover.classList.contains("open")) return;
  placeAnchoredPopover(els.concatenateColumnPopover, els.concatenateColumnButton.getBoundingClientRect());
}

function closeConcatenateColumnPopover() {
  concatenatePopoverResizeObserver?.disconnect();
  els.concatenateColumnPopover.classList.remove("open");
  els.concatenateColumnButton.setAttribute("aria-expanded", "false");
  setConcatenateValidation();
}

function closeRowFilterPopover() {
  els.rowFilterPopover.classList.remove("open");
  els.rowFilterButton.setAttribute("aria-expanded", "false");
}

function closeExportPopover() {
  els.exportPopover.classList.remove("open");
  els.exportMenuButton.setAttribute("aria-expanded", "false");
}

function closeClipboardImportPopover() {
  els.clipboardImportPopover.classList.remove("open");
  els.clipboardImportButton.setAttribute("aria-expanded", "false");
}

function placeAnchoredPopover(popover, anchorRect, { alignEnd = false, allowAbove = false } = {}) {
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const margin = 8;
  const gap = 6;
  const desiredLeft = alignEnd ? anchorRect.right - width : anchorRect.left;
  const below = anchorRect.bottom + gap;
  const above = anchorRect.top - height - gap;
  const bottomLimit = window.innerHeight - height - margin;
  const left = Math.max(margin, Math.min(desiredLeft, window.innerWidth - width - margin));
  const top = allowAbove && below > bottomLimit && above >= margin
    ? above
    : Math.max(margin, Math.min(below, bottomLimit));
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
  setPopoverTransformOrigin(popover, anchorRect);
}

function setPopoverTransformOrigin(popover, anchorRect) {
  if (!popover || !anchorRect || window.matchMedia(LAYOUT_QUERIES.compact).matches) return;
  const rect = popover.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = Math.max(16, Math.min(rect.width - 16, anchorRect.left + anchorRect.width / 2 - rect.left));
  const y = anchorRect.bottom <= rect.top + rect.height / 2 ? 0 : rect.height;
  popover.style.setProperty("--popover-origin", `${x}px ${y}px`);
}

function eventPathContains(event, element) {
  if (!element) return false;
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  return path.length ? path.includes(element) : element.contains(event.target);
}

// 一次 click 的 target 是 mousedown 与 mouseup 目标的最近共同祖先。在弹层里按下、
// 拖到弹层外面松手（划选文字、拖 resize 手柄都会这样），click 就落在弹层外面，
// 只看 click 会把它当成"点了外面"而把弹层关掉——拖得越快越容易越界。
// 因此要求 click 路径和 pointerdown 的落点**都**在给定元素之外，才算外部交互。
function isOutsideInteraction(event, ...elements) {
  const targets = elements.filter(Boolean);
  if (targets.some((element) => eventPathContains(event, element))) return false;
  const origin = state.lastPointerDownTarget;
  if (!(origin instanceof Node) || !origin.isConnected) return true;
  return !targets.some((element) => element === origin || element.contains(origin));
}

// 与 isOutsideInteraction 配套：按选择器判断时，pointerdown 的落点也要一起看。
function interactionOriginMatches(selector) {
  const origin = state.lastPointerDownTarget;
  if (!(origin instanceof Element) || !origin.isConnected) return false;
  return Boolean(origin.closest(selector));
}

function eventPathHasSelector(event, selector) {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  if (path.length) {
    return path.some((node) => node instanceof Element && node.matches(selector));
  }
  return event.target instanceof Element ? Boolean(event.target.closest(selector)) : false;
}

function getOpenManagedDialog() {
  return [els.recoveryDraftBackdrop, els.shortcutHelpBackdrop, els.commandPaletteBackdrop, els.modalBackdrop]
    .find((backdrop) => backdrop.classList.contains("open")) || null;
}

function openManagedDialog(backdrop, initialFocus) {
  if (!backdrop.classList.contains("open")) dialogReturnFocus.set(backdrop, document.activeElement);
  backdrop.classList.add("open");
  els.appRoot.inert = true;
  requestAnimationFrame(() => initialFocus?.focus());
}

function closeManagedDialog(backdrop) {
  if (!backdrop.classList.contains("open")) return;
  backdrop.classList.remove("open");
  const remainingDialog = getOpenManagedDialog();
  els.appRoot.inert = Boolean(remainingDialog);
  const returnFocus = dialogReturnFocus.get(backdrop);
  dialogReturnFocus.delete(backdrop);
  if (
    returnFocus instanceof HTMLElement &&
    returnFocus.isConnected &&
    (!els.appRoot.inert || remainingDialog?.contains(returnFocus))
  ) {
    returnFocus.focus();
  }
}
