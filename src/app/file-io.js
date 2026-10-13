function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function delimiterLabel(delimiter) {
  return describeCsvDelimiter(delimiter);
}

function setProgress(progress, label) {
  els.progressBar.style.transform = `scaleX(${Math.max(0, Math.min(1, progress))})`;
  if (label) els.leftStatus.textContent = label;
}

function normalizeTextParts(content) {
  return Array.isArray(content) ? content : [content];
}

function downloadText(filename, content, mime = "text/csv;charset=utf-8") {
  const blob = new Blob(["\ufeff", ...normalizeTextParts(content)], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function downloadBinaryFile(filename, buffer, mime) {
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// 拆分导出时逐份调用 showSaveFilePicker 会连弹 N 次系统对话框。支持目录选择的
// 浏览器改成选一次目录、写 N 个文件；不支持的仍然退回逐份保存。
async function pickExportDirectory() {
  if (!window.showDirectoryPicker) return { directory: null, cancelled: false };
  try {
    const directory = await window.showDirectoryPicker({ id: "file-viewer-export", mode: "readwrite" });
    return { directory, cancelled: false };
  } catch (error) {
    if (error?.name === "AbortError") return { directory: null, cancelled: true };
    // 权限被拒或环境不支持：退回逐份保存，不要让导出直接失败
    return { directory: null, cancelled: false };
  }
}

async function createDirectoryFileWritable(directory, filename) {
  const handle = await directory.getFileHandle(filename, { create: true });
  return handle.createWritable();
}

async function saveTextFileToDirectory(directory, filename, content, mime = "text/csv;charset=utf-8") {
  const parts = normalizeTextParts(content);
  const writable = await createDirectoryFileWritable(directory, filename);
  try {
    await writable.write(new Blob(["\ufeff", ...parts], { type: mime }));
    await writable.close();
  } catch (error) {
    if (writable.abort) await writable.abort().catch(() => {});
    throw error;
  }
}

async function saveBinaryFileToDirectory(directory, filename, buffer, mime) {
  const writable = await createDirectoryFileWritable(directory, filename);
  try {
    await writable.write(new Blob([buffer], { type: mime }));
    await writable.close();
  } catch (error) {
    if (writable.abort) await writable.abort().catch(() => {});
    throw error;
  }
}

async function saveBinaryFile(filename, buffer, mime) {
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: "Excel workbook", accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(new Blob([buffer], { type: mime }));
      await writable.close();
      els.leftStatus.textContent = "已导出 XLSX 文件";
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  downloadBinaryFile(filename, buffer, mime);
}

async function openTextFileWritable(filename) {
  if (!window.showSaveFilePicker) return { writable: null, cancelled: false };
  const options = {
    suggestedName: filename,
    types: [
      {
        description: "CSV file",
        accept: { "text/csv": [".csv"] },
      },
    ],
  };
  if (state.sourceFileHandle) options.startIn = state.sourceFileHandle;
  try {
    const handle = await window.showSaveFilePicker(options);
    return { writable: await handle.createWritable(), cancelled: false };
  } catch (error) {
    if (error?.name === "AbortError") return { writable: null, cancelled: true };
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename });
      return { writable: await handle.createWritable(), cancelled: false };
    } catch (fallbackError) {
      if (fallbackError?.name === "AbortError") return { writable: null, cancelled: true };
      throw fallbackError;
    }
  }
}

async function saveTextFile(filename, content, mime = "text/csv;charset=utf-8") {
  const parts = normalizeTextParts(content);
  if (window.showSaveFilePicker) {
    const options = {
      suggestedName: filename,
      types: [
        {
          description: "CSV file",
          accept: { "text/csv": [".csv"] },
        },
      ],
    };
    if (state.sourceFileHandle) options.startIn = state.sourceFileHandle;
    try {
      const handle = await window.showSaveFilePicker(options);
      const writable = await handle.createWritable();
      await writable.write(new Blob(["\ufeff", ...parts], { type: mime }));
      await writable.close();
      els.leftStatus.textContent = "已导出文件";
      return;
    } catch (error) {
      if (error && error.name === "AbortError") return;
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename });
        const writable = await handle.createWritable();
        await writable.write(new Blob(["\ufeff", ...parts], { type: mime }));
        await writable.close();
        els.leftStatus.textContent = "已导出文件";
        return;
      } catch (fallbackError) {
        if (fallbackError && fallbackError.name === "AbortError") return;
      }
    }
  }
  downloadText(filename, parts, mime);
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showToast(message, options = {}) {
  const toast = document.createElement("div");
  toast.className = `toast${options.tone === "error" ? " error" : ""}`;
  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;
  toast.appendChild(text);

  const configuredDuration = Number(options.duration);
  let remaining = Number.isFinite(configuredDuration)
    ? Math.max(0, configuredDuration)
    : options.tone === "error" ? 7000 : 3200;
  let timer = 0;
  let timerStartedAt = 0;
  let pausedForPointer = false;
  let pausedForFocus = false;
  let dismissed = false;

  const clearTimer = (updateRemaining = true) => {
    if (!timer) return;
    window.clearTimeout(timer);
    timer = 0;
    if (updateRemaining) remaining = Math.max(0, remaining - (performance.now() - timerStartedAt));
  };

  const shouldPauseTimer = () => document.hidden || pausedForPointer || pausedForFocus;

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearTimer(false);
    document.removeEventListener("visibilitychange", syncTimer);
    toast.classList.add("dismissing");
    const remove = () => toast.remove();
    toast.addEventListener("transitionend", remove, { once: true });
    window.setTimeout(remove, 220);
  };

  const startTimer = () => {
    if (dismissed || timer || shouldPauseTimer()) return;
    if (remaining <= 0) {
      dismiss();
      return;
    }
    timerStartedAt = performance.now();
    timer = window.setTimeout(() => {
      timer = 0;
      remaining = 0;
      dismiss();
    }, remaining);
  };

  function syncTimer() {
    if (shouldPauseTimer()) clearTimer();
    else startTimer();
  }

  const pauseForPointer = () => {
    pausedForPointer = true;
    syncTimer();
  };
  const resumeForPointer = () => {
    pausedForPointer = false;
    syncTimer();
  };
  const pauseForFocus = () => {
    pausedForFocus = true;
    syncTimer();
  };
  const resumeForFocus = (event) => {
    pausedForFocus = Boolean(event.relatedTarget && toast.contains(event.relatedTarget));
    syncTimer();
  };

  document.addEventListener("visibilitychange", syncTimer);
  toast.addEventListener("pointerenter", pauseForPointer);
  toast.addEventListener("pointerleave", resumeForPointer);
  toast.addEventListener("focusin", pauseForFocus);
  toast.addEventListener("focusout", resumeForFocus);
  toast.dismissToast = dismiss;
  if (options.actionLabel && typeof options.onAction === "function") {
    const action = document.createElement("button");
    action.type = "button";
    action.textContent = options.actionLabel;
    action.addEventListener("click", () => {
      dismiss();
      options.onAction();
    });
    toast.appendChild(action);
  }

  const activeToasts = [...els.toastRegion.children]
    .filter((item) => !item.classList.contains("dismissing"));
  if (activeToasts.length >= 3) {
    const oldest = activeToasts[0];
    if (typeof oldest.dismissToast === "function") oldest.dismissToast();
    else oldest.remove();
  }
  els.toastRegion.appendChild(toast);
  startTimer();
}
