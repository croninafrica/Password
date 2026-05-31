import {
  SESSION_TIMEOUT_MS,
  clearUnlockedSession,
  deleteEntry,
  filterEntries,
  getUnlockedSessionExpiresAt,
  hasVault,
  initializeVault,
  keepUnlockedSessionAlive,
  restoreUnlockedSession,
  startUnlockedSession,
  unlockVault,
  upsertEntry
} from "./crypto-vault.js";

const elements = {
  setupView: document.querySelector("#setupView"),
  unlockView: document.querySelector("#unlockView"),
  appView: document.querySelector("#appView"),
  setupPassword: document.querySelector("#setupPassword"),
  setupPasswordConfirm: document.querySelector("#setupPasswordConfirm"),
  setupButton: document.querySelector("#setupButton"),
  unlockRail: document.querySelector("#unlockRail"),
  unlockSlots: [...document.querySelectorAll("[data-unlock-slot]")],
  unlockPassword: document.querySelector("#unlockPassword"),
  unlockButton: document.querySelector("#unlockButton"),
  entryOrigin: document.querySelector("#entryOrigin"),
  entryUsername: document.querySelector("#entryUsername"),
  entryPassword: document.querySelector("#entryPassword"),
  showPasswordToggle: document.querySelector("#showPasswordToggle"),
  saveEntryButton: document.querySelector("#saveEntryButton"),
  cancelEditButton: document.querySelector("#cancelEditButton"),
  formTitle: document.querySelector("#formTitle"),
  searchInput: document.querySelector("#searchInput"),
  allEntries: document.querySelector("#allEntries"),
  entryCount: document.querySelector("#entryCount"),
  lockButton: document.querySelector("#lockButton"),
  statusMessage: document.querySelector("#statusMessage")
};

const state = {
  key: null,
  vault: null,
  editingId: "",
  idleTimerId: 0,
  lastSessionTouchAt: 0,
  autoUnlockTimerId: 0,
  unlockAttemptId: 0
};

function showStatus(message, kind = "info") {
  elements.statusMessage.textContent = message;
  elements.statusMessage.dataset.kind = kind;
}

function showOnly(view) {
  for (const element of [elements.setupView, elements.unlockView, elements.appView]) {
    element.classList.add("hidden");
  }

  view.classList.remove("hidden");
}

function requireMasterPassword(value) {
  if (value.length < 8) {
    throw new Error("主密码至少需要 8 位。");
  }
}

function scheduleIdleLock() {
  window.clearTimeout(state.idleTimerId);

  if (!state.key) {
    return;
  }

  state.idleTimerId = window.setTimeout(handleIdleTimeout, SESSION_TIMEOUT_MS + 250);
}

async function handleIdleTimeout() {
  if (!state.key) {
    return;
  }

  const expiresAt = await getUnlockedSessionExpiresAt();
  const remainingMs = expiresAt - Date.now();

  if (remainingMs > 0) {
    window.clearTimeout(state.idleTimerId);
    state.idleTimerId = window.setTimeout(handleIdleTimeout, remainingMs + 250);
    return;
  }

  await lockVault("已超过 10 分钟无操作，请重新解锁。");
}

async function noteVaultActivity({ force = false } = {}) {
  if (!state.key) {
    return true;
  }

  const now = Date.now();

  if (!force && now - state.lastSessionTouchAt < 5000) {
    scheduleIdleLock();
    return true;
  }

  const isAlive = await keepUnlockedSessionAlive();

  if (!isAlive) {
    await lockVault("已超过 10 分钟无操作，请重新解锁。");
    return false;
  }

  state.lastSessionTouchAt = now;
  scheduleIdleLock();
  return true;
}

async function activateVaultSession(result) {
  state.key = result.key;
  state.vault = result.vault;
  state.lastSessionTouchAt = Date.now();
  scheduleIdleLock();
}

function renderUnlockSlots() {
  const length = elements.unlockPassword.value.length;
  const activeIndex = Math.min(length, elements.unlockSlots.length - 1);
  const isFocused = document.activeElement === elements.unlockPassword;

  elements.unlockRail.dataset.overflow = length > elements.unlockSlots.length ? "true" : "false";

  elements.unlockSlots.forEach((slot, index) => {
    slot.classList.toggle("is-filled", index < length);
    slot.classList.toggle("is-active", isFocused && index === activeIndex);
  });
}

function scheduleAutoUnlock() {
  window.clearTimeout(state.autoUnlockTimerId);

  if (state.key || elements.unlockPassword.value.length < 8) {
    return;
  }

  state.autoUnlockTimerId = window.setTimeout(() => {
    attemptUnlock({ silent: true });
  }, 500);
}

function handleUnlockPasswordInput() {
  renderUnlockSlots();
  scheduleAutoUnlock();
}

function getEntryById(entryId) {
  return state.vault.entries.find((entry) => entry.id === entryId);
}

function resetEntryForm() {
  state.editingId = "";
  elements.formTitle.textContent = "新增或编辑";
  elements.entryOrigin.value = "";
  elements.entryUsername.value = "";
  elements.entryPassword.value = "";
  elements.entryPassword.type = elements.showPasswordToggle.checked ? "text" : "password";
  elements.saveEntryButton.textContent = "保存";
  elements.cancelEditButton.classList.add("hidden");
}

function editEntry(entryId) {
  const entry = getEntryById(entryId);

  if (!entry) {
    return;
  }

  state.editingId = entry.id;
  elements.formTitle.textContent = "编辑条目";
  elements.entryOrigin.value = entry.origin;
  elements.entryUsername.value = entry.username;
  elements.entryPassword.value = entry.password;
  elements.saveEntryButton.textContent = "更新";
  elements.cancelEditButton.classList.remove("hidden");
  elements.entryOrigin.focus();
}

function emptyState(text) {
  const element = document.createElement("p");
  element.className = "empty-state";
  element.textContent = text;
  return element;
}

function createEntryCard(entry) {
  const card = document.createElement("article");
  card.className = "entry-card";
  card.dataset.id = entry.id;
  card.innerHTML = `
    <div class="entry-main">
      <strong></strong>
      <span></span>
    </div>
    <div class="entry-actions">
      <button class="secondary-button" data-action="edit" type="button">编辑</button>
      <button class="danger-button" data-action="delete" type="button">删除</button>
    </div>
  `;
  card.querySelector("strong").textContent = entry.username || "未命名用户";
  card.querySelector("span").textContent = entry.origin;

  return card;
}

function renderEntries() {
  const entries = filterEntries(state.vault, elements.searchInput.value);

  elements.entryCount.textContent = String(state.vault.entries.length);
  elements.allEntries.replaceChildren(
    ...(entries.length
      ? entries.map((entry) => createEntryCard(entry))
      : [emptyState("没有匹配的密码条目。")])
  );
}

async function refreshAfterVaultChange(nextVault, message) {
  state.vault = nextVault;
  await noteVaultActivity({ force: true });
  renderEntries();
  showStatus(message, "success");
}

async function handleSetup() {
  const masterPassword = elements.setupPassword.value;
  const confirmPassword = elements.setupPasswordConfirm.value;

  try {
    requireMasterPassword(masterPassword);

    if (masterPassword !== confirmPassword) {
      throw new Error("两次输入的主密码不一致。");
    }

    const result = await initializeVault(masterPassword);
    await startUnlockedSession(result.key);
    await activateVaultSession(result);
    elements.setupPassword.value = "";
    elements.setupPasswordConfirm.value = "";
    showOnly(elements.appView);
    renderEntries();
    showStatus("加密密码库已创建。", "success");
  } catch (error) {
    showStatus(error.message, "error");
  }
}

async function attemptUnlock({ silent = false } = {}) {
  const password = elements.unlockPassword.value;

  if (password.length < 8) {
    if (!silent) {
      showStatus("主密码至少需要 8 位。", "error");
    }

    return false;
  }

  const attemptId = ++state.unlockAttemptId;

  try {
    if (!silent) {
      showStatus("正在解锁...", "info");
    }

    const result = await unlockVault(password);

    if (attemptId !== state.unlockAttemptId || elements.unlockPassword.value !== password) {
      return false;
    }

    await startUnlockedSession(result.key);
    await activateVaultSession(result);
    elements.unlockPassword.value = "";
    renderUnlockSlots();
    showOnly(elements.appView);
    renderEntries();
    showStatus("已解锁。", "success");
    return true;
  } catch (error) {
    if (!silent && attemptId === state.unlockAttemptId) {
      showStatus("主密码不正确，无法解锁。", "error");
    }

    return false;
  }
}

async function handleUnlock() {
  window.clearTimeout(state.autoUnlockTimerId);
  await attemptUnlock();
}

async function handleSaveEntry() {
  try {
    if (!(await noteVaultActivity({ force: true }))) {
      return;
    }

    const origin = elements.entryOrigin.value;
    const username = elements.entryUsername.value.trim();
    const password = elements.entryPassword.value;

    if (!origin || !username || !password) {
      throw new Error("网站、用户名和密码都需要填写。");
    }

    const existingEntry = state.editingId ? getEntryById(state.editingId) : null;
    const nextVault = await upsertEntry(state.key, state.vault, {
      id: state.editingId,
      origin,
      username,
      password,
      createdAt: existingEntry?.createdAt
    });

    resetEntryForm();
    await refreshAfterVaultChange(nextVault, "密码已保存。");
  } catch (error) {
    const message = error.message === "INVALID_ORIGIN" ? "网站必须是完整地址，例如 https://example.com。" : error.message;
    showStatus(message, "error");
  }
}

async function handleEntryAction(event) {
  const button = event.target.closest("button[data-action]");

  if (!button) {
    return;
  }

  if (!(await noteVaultActivity({ force: true }))) {
    return;
  }

  const entryId = button.closest(".entry-card")?.dataset.id;
  const entry = getEntryById(entryId);

  if (!entry) {
    return;
  }

  if (button.dataset.action === "edit") {
    editEntry(entry.id);
    return;
  }

  if (button.dataset.action === "delete") {
    if (!confirm(`删除 ${entry.username} 的密码？`)) {
      return;
    }

    const nextVault = await deleteEntry(state.key, state.vault, entry.id);
    await refreshAfterVaultChange(nextVault, "密码已删除。");
  }
}

async function lockVault(message = "已锁定。") {
  window.clearTimeout(state.idleTimerId);
  window.clearTimeout(state.autoUnlockTimerId);
  state.unlockAttemptId += 1;
  await clearUnlockedSession();
  state.key = null;
  state.vault = null;
  state.editingId = "";
  state.lastSessionTouchAt = 0;
  resetEntryForm();
  showOnly(elements.unlockView);
  elements.unlockPassword.focus();
  renderUnlockSlots();
  showStatus(message, "info");
}

async function init() {
  if (await hasVault()) {
    const restoredSession = await restoreUnlockedSession();

    if (restoredSession) {
      await activateVaultSession(restoredSession);
      showOnly(elements.appView);
      renderEntries();
      showStatus("已保持解锁，10 分钟无操作后自动锁定。", "success");
      return;
    }

    showOnly(elements.unlockView);
    elements.unlockPassword.focus();
    renderUnlockSlots();
  } else {
    showOnly(elements.setupView);
    elements.setupPassword.focus();
  }
}

elements.setupButton.addEventListener("click", handleSetup);
elements.unlockButton.addEventListener("click", handleUnlock);
elements.saveEntryButton.addEventListener("click", handleSaveEntry);
elements.cancelEditButton.addEventListener("click", resetEntryForm);
elements.searchInput.addEventListener("input", () => {
  renderEntries();
  noteVaultActivity();
});
elements.allEntries.addEventListener("click", handleEntryAction);
elements.lockButton.addEventListener("click", () => {
  lockVault();
});
elements.unlockRail.addEventListener("click", () => elements.unlockPassword.focus());
elements.unlockPassword.addEventListener("input", handleUnlockPasswordInput);
elements.unlockPassword.addEventListener("focus", renderUnlockSlots);
elements.unlockPassword.addEventListener("blur", renderUnlockSlots);
document.addEventListener("pointerdown", () => {
  noteVaultActivity();
});
document.addEventListener("keydown", () => {
  noteVaultActivity();
});
document.addEventListener("input", () => {
  noteVaultActivity();
});
elements.showPasswordToggle.addEventListener("change", () => {
  elements.entryPassword.type = elements.showPasswordToggle.checked ? "text" : "password";
});
elements.setupPasswordConfirm.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    handleSetup();
  }
});
elements.unlockPassword.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    handleUnlock();
  }
});

init();
