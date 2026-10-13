function getDatasetRecoveryKey(file = state.file) {
  if (!file || !Number.isFinite(Number(file.lastModified))) return "";
  return [file.kind || "Table", file.name || "", file.size || 0, Number(file.lastModified), file.delimiter || ""].join("|");
}

function getRecoveryDraftChanges() {
  const changes = new Map();
  state.editedCells.forEach((originalValue, key) => {
    const [rowIndex, columnIndex] = key.split(":").map(Number);
    if (!hasDataRowIndex(rowIndex) || !Number.isInteger(columnIndex)) return;
    changes.set(key, {
      rowIndex,
      columnIndex,
      value: String(getDataCellValue(rowIndex, columnIndex) ?? ""),
    });
  });
  if (hasPendingCellEditChange()) {
    const edit = state.cellEdit;
    changes.set(getCellKey(edit.rowIndex, edit.columnIndex), {
      rowIndex: edit.rowIndex,
      columnIndex: edit.columnIndex,
      value: String(edit.value ?? ""),
    });
  }
  return [...changes.values()];
}

function hasWorkspaceRecoveryChanges() {
  return getRecoveryDraftChanges().length > 0;
}

function createRecoveryDraftSnapshot() {
  const key = state.datasetRecoveryKey;
  const changes = getRecoveryDraftChanges();
  if (!key || !changes.length) return null;
  return {
    key,
    version: 1,
    savedAt: Date.now(),
    file: {
      name: state.file?.name || "",
      kind: state.file?.kind || "",
      delimiter: state.file?.delimiter || "",
    },
    changes,
  };
}

function getRecoveryDraftSessionKey(key) {
  return `${RECOVERY_DRAFT_SESSION_PREFIX}${key}`;
}

function readRecoveryDraftFromSession(key) {
  try {
    const raw = sessionStorage.getItem(getRecoveryDraftSessionKey(key));
    const draft = raw ? JSON.parse(raw) : null;
    return draft?.key === key && Array.isArray(draft.changes) ? draft : null;
  } catch {
    return null;
  }
}

function writeRecoveryDraftToSession(draft) {
  try {
    sessionStorage.setItem(getRecoveryDraftSessionKey(draft.key), JSON.stringify(draft));
  } catch {
    // IndexedDB remains available as the larger best-effort recovery store.
  }
}

function clearRecoveryDraftFromSession(key) {
  try {
    sessionStorage.removeItem(getRecoveryDraftSessionKey(key));
  } catch {
    // Storage can be disabled in private or restricted contexts.
  }
}

function openRecoveryDraftDatabase() {
  if (!window.indexedDB) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(RECOVERY_DRAFT_DATABASE, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(RECOVERY_DRAFT_STORE)) {
        database.createObjectStore(RECOVERY_DRAFT_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开本地恢复草稿"));
  });
}

async function readRecoveryDraftFromIndexedDb(key) {
  const database = await openRecoveryDraftDatabase();
  if (!database) return null;
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(RECOVERY_DRAFT_STORE, "readonly").objectStore(RECOVERY_DRAFT_STORE).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("无法读取本地恢复草稿"));
    });
  } finally {
    database.close();
  }
}

async function writeRecoveryDraftToIndexedDb(draft) {
  const database = await openRecoveryDraftDatabase();
  if (!database) return;
  try {
    await new Promise((resolve, reject) => {
      const request = database.transaction(RECOVERY_DRAFT_STORE, "readwrite").objectStore(RECOVERY_DRAFT_STORE).put(draft);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("无法保存本地恢复草稿"));
    });
  } finally {
    database.close();
  }
}

async function deleteRecoveryDraftFromIndexedDb(key) {
  const database = await openRecoveryDraftDatabase();
  if (!database) return;
  try {
    await new Promise((resolve, reject) => {
      const request = database.transaction(RECOVERY_DRAFT_STORE, "readwrite").objectStore(RECOVERY_DRAFT_STORE).delete(key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("无法删除本地恢复草稿"));
    });
  } finally {
    database.close();
  }
}

function persistRecoveryDraft(draft) {
  writeRecoveryDraftToSession(draft);
  writeRecoveryDraftToIndexedDb(draft).catch(() => {});
}

function clearRecoveryDraft(key = state.datasetRecoveryKey) {
  if (!key) return;
  clearRecoveryDraftFromSession(key);
  deleteRecoveryDraftFromIndexedDb(key).catch(() => {});
}

function handleBeforeUnload(event) {
  if (!hasWorkspaceRecoveryChanges()) return;
  flushRecoveryDraft();
  event.preventDefault();
  event.returnValue = "";
}

function syncPageLeaveGuard() {
  const shouldGuard = hasWorkspaceRecoveryChanges();
  if (shouldGuard === state.hasBeforeUnloadGuard) return;
  state.hasBeforeUnloadGuard = shouldGuard;
  if (shouldGuard) window.addEventListener("beforeunload", handleBeforeUnload);
  else window.removeEventListener("beforeunload", handleBeforeUnload);
}

function flushRecoveryDraft() {
  if (state.pendingRecoveryDraft?.key === state.datasetRecoveryKey) return;
  if (state.recoveryDraftSaveTimer) {
    clearTimeout(state.recoveryDraftSaveTimer);
    state.recoveryDraftSaveTimer = 0;
  }
  const draft = createRecoveryDraftSnapshot();
  if (draft) persistRecoveryDraft(draft);
  else clearRecoveryDraft();
  syncPageLeaveGuard();
}

function scheduleRecoveryDraftSave() {
  if (state.pendingRecoveryDraft?.key === state.datasetRecoveryKey) return;
  syncPageLeaveGuard();
  if (state.recoveryDraftSaveTimer) clearTimeout(state.recoveryDraftSaveTimer);
  const datasetRecoveryKey = state.datasetRecoveryKey;
  state.recoveryDraftSaveTimer = window.setTimeout(() => {
    state.recoveryDraftSaveTimer = 0;
    if (datasetRecoveryKey !== state.datasetRecoveryKey) return;
    flushRecoveryDraft();
  }, RECOVERY_DRAFT_SAVE_DELAY);
}

function closeRecoveryDraftDialog() {
  if (els.recoveryDraftBackdrop.classList.contains("open")) closeManagedDialog(els.recoveryDraftBackdrop);
  state.pendingRecoveryDraft = null;
}

async function checkForRecoveryDraft() {
  const key = state.datasetRecoveryKey;
  if (!key || hasWorkspaceRecoveryChanges()) return;
  const token = state.recoveryDraftCheckToken + 1;
  state.recoveryDraftCheckToken = token;
  const sessionDraft = readRecoveryDraftFromSession(key);
  let indexedDraft = null;
  try {
    indexedDraft = await readRecoveryDraftFromIndexedDb(key);
  } catch {
    // Session storage still provides same-tab recovery when IndexedDB is unavailable.
  }
  if (token !== state.recoveryDraftCheckToken || key !== state.datasetRecoveryKey) return;
  const draft = [sessionDraft, indexedDraft]
    .filter((item) => item?.key === key && Array.isArray(item.changes) && item.changes.length)
    .sort((left, right) => Number(right.savedAt || 0) - Number(left.savedAt || 0))[0];
  if (!draft) return;
  state.pendingRecoveryDraft = draft;
  els.recoveryDraftSummary.textContent = `检测到此文件有 ${draft.changes.length.toLocaleString()} 个未保存的 cell 编辑。草稿仅保存在当前浏览器，不包含完整源文件。`;
  openManagedDialog(els.recoveryDraftBackdrop, els.restoreRecoveryDraftButton);
}

async function restoreRecoveryDraft() {
  const draft = state.pendingRecoveryDraft;
  if (!draft || draft.key !== state.datasetRecoveryKey) return;
  const loadToken = state.loadToken;
  const targets = draft.changes.filter((change) => hasDataRowIndex(change.rowIndex) &&
    Number.isInteger(change.columnIndex) && change.columnIndex >= 0 && change.columnIndex < state.headers.length);
  let previousValues;
  try {
    previousValues = await readDataCellValues(targets);
  } catch (error) {
    if (!isCurrentLoad(loadToken) || state.pendingRecoveryDraft !== draft) return;
    els.leftStatus.textContent = `恢复草稿失败：${error.message}`;
    els.recoveryDraftSummary.textContent = `恢复草稿失败：${error.message}。原草稿已保留，可重试或丢弃。`;
    return;
  }
  if (!isCurrentLoad(loadToken) || !previousValues || state.pendingRecoveryDraft !== draft) return;
  const changes = [];
  for (const [index, change] of targets.entries()) {
    const changed = setCellValue(change.rowIndex, change.columnIndex, change.value, {
      previousValue: previousValues[index],
      recordHistory: false,
      invalidateCache: false,
      refreshIssues: false,
    });
    if (changed) changes.push(change);
  }
  closeRecoveryDraftDialog();
  if (changes.length) {
    refreshAfterCellValueBatchChange(changes);
    els.leftStatus.textContent = `已恢复 ${changes.length.toLocaleString()} 个未保存编辑`;
  } else {
    syncEditSummary();
    els.leftStatus.textContent = "恢复草稿中没有需要应用的编辑";
  }
  scheduleRecoveryDraftSave();
}

function discardRecoveryDraft() {
  const key = state.pendingRecoveryDraft?.key || state.datasetRecoveryKey;
  clearRecoveryDraft(key);
  closeRecoveryDraftDialog();
  els.leftStatus.textContent = "已丢弃本地恢复草稿";
}

function confirmDatasetReplacement() {
  if (!hasWorkspaceRecoveryChanges()) return true;
  flushRecoveryDraft();
  return window.confirm("当前文件有未保存的编辑。继续加载新文件吗？这些编辑会保留为本浏览器中的恢复草稿。");
}
