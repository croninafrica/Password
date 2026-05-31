(() => {
  if (window.__LIGHT_PASSWORD_VAULT_CONTENT_READY__) {
    return;
  }

  window.__LIGHT_PASSWORD_VAULT_CONTENT_READY__ = true;

  const usernameHints = [
    "user",
    "email",
    "login",
    "account",
    "name",
    "phone",
    "mobile"
  ];

  const textInputTypes = new Set([
    "",
    "email",
    "number",
    "search",
    "tel",
    "text",
    "url"
  ]);
  const promptHostId = "__light_password_vault_save_prompt__";
  let promptHost = null;
  let promptShadow = null;
  let promptTimerId = 0;
  let activePromptKey = "";
  let dismissedPromptKey = "";
  let savedPromptKey = "";
  let activeCredentialSnapshot = null;

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function isVisible(element) {
    const style = window.getComputedStyle(element);

    return (
      !element.disabled &&
      !element.readOnly &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      element.getClientRects().length > 0
    );
  }

  function getInputType(input) {
    return (input.getAttribute("type") || "").toLowerCase();
  }

  function isTextInput(input) {
    return textInputTypes.has(getInputType(input));
  }

  function getVisibleInputs(scope = document) {
    return [...scope.querySelectorAll("input")].filter(isVisible);
  }

  function getFieldText(input) {
    return [
      input.name,
      input.id,
      input.autocomplete,
      input.placeholder,
      input.getAttribute("aria-label")
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  function scoreUsernameInput(input, passwordInput) {
    const fieldText = getFieldText(input);
    let score = 0;

    if (input.autocomplete === "username" || input.autocomplete === "email") {
      score += 50;
    }

    if (getInputType(input) === "email") {
      score += 35;
    }

    if (usernameHints.some((hint) => fieldText.includes(hint))) {
      score += 25;
    }

    if (
      passwordInput &&
      (input.compareDocumentPosition(passwordInput) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) {
      score += 10;
    }

    return score;
  }

  function findPasswordInput() {
    const passwordInputs = getVisibleInputs().filter((input) => getInputType(input) === "password");

    return (
      passwordInputs.find((input) => input.autocomplete === "current-password") ||
      passwordInputs[0] ||
      null
    );
  }

  function findUsernameInput(passwordInput) {
    const form = passwordInput?.closest("form");
    const scopedInputs = form ? getVisibleInputs(form) : getVisibleInputs();
    const candidates = scopedInputs.filter((input) => {
      return input !== passwordInput && isTextInput(input);
    });

    if (!candidates.length) {
      return null;
    }

    return candidates
      .map((input) => ({
        input,
        score: scoreUsernameInput(input, passwordInput)
      }))
      .sort((left, right) => right.score - left.score)[0].input;
  }

  function setNativeInputValue(input, value) {
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

    if (valueSetter) {
      valueSetter.call(input, value);
    } else {
      input.value = value;
    }

    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function readCredentialFields() {
    const passwordInput = findPasswordInput();
    const usernameInput = findUsernameInput(passwordInput);

    return {
      username: usernameInput?.value || "",
      password: passwordInput?.value || "",
      foundUsername: Boolean(usernameInput),
      foundPassword: Boolean(passwordInput)
    };
  }

  function fillCredentialFields({ username, password }) {
    const passwordInput = findPasswordInput();
    const usernameInput = findUsernameInput(passwordInput);
    const result = {
      filledUsername: false,
      filledPassword: false
    };

    if (usernameInput) {
      setNativeInputValue(usernameInput, username);
      result.filledUsername = true;
    }

    if (passwordInput) {
      setNativeInputValue(passwordInput, password);
      result.filledPassword = true;
    }

    if (usernameInput || passwordInput) {
      (passwordInput || usernameInput).focus();
    }

    return result;
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError;

        if (error) {
          reject(new Error(error.message));
          return;
        }

        resolve(response);
      });
    });
  }

  function getCredentialSnapshot() {
    const passwordInput = findPasswordInput();
    const usernameInput = findUsernameInput(passwordInput);

    return {
      origin: window.location.origin,
      username: (usernameInput?.value || "").trim(),
      password: passwordInput?.value || "",
      foundUsername: Boolean(usernameInput),
      foundPassword: Boolean(passwordInput),
      passwordInput
    };
  }

  function hasCredentialPair(snapshot) {
    return (
      snapshot.foundUsername &&
      snapshot.foundPassword &&
      snapshot.username.length > 0 &&
      snapshot.password.length > 0
    );
  }

  function getPromptKey(snapshot) {
    return `${snapshot.origin}\n${snapshot.username}\n${snapshot.password}`;
  }

  function ensurePromptShadow() {
    if (promptHost && document.documentElement.contains(promptHost)) {
      return promptShadow;
    }

    promptHost = document.createElement("div");
    promptHost.id = promptHostId;
    promptHost.style.position = "fixed";
    promptHost.style.zIndex = "2147483647";
    promptHost.style.fontFamily = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
    promptHost.style.pointerEvents = "auto";
    promptShadow = promptHost.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      .vault-prompt {
        box-sizing: border-box;
        overflow: hidden;
        border: 1px solid #dbe3ee;
        border-radius: 8px;
        background: #ffffff;
        color: #172033;
        box-shadow: 0 12px 28px rgba(23, 32, 51, 0.14);
        font-size: 13px;
        line-height: 1.45;
      }

      .vault-prompt__row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 10px;
      }

      .vault-prompt__status {
        margin: 0;
        border-top: 1px solid #edf1f6;
        background: #fbfdff;
        color: #667085;
        font-size: 12px;
        overflow-wrap: anywhere;
        padding: 7px 10px;
      }

      .vault-prompt__status[data-kind="success"] {
        color: #067647;
      }

      .vault-prompt__status[data-kind="error"] {
        color: #b42318;
      }

      button {
        min-height: 32px;
        border: 0;
        border-radius: 8px;
        cursor: pointer;
        font: inherit;
        font-weight: 800;
        padding: 6px 10px;
      }

      button:focus-visible {
        outline: 3px solid rgba(37, 99, 235, 0.18);
        outline-offset: 2px;
      }

      button:disabled {
        cursor: not-allowed;
        opacity: 0.65;
      }

      .vault-prompt__dismiss {
        display: grid;
        flex: 0 0 36px;
        width: 36px;
        place-items: center;
        border: 1px solid #dbe3ee;
        background: #f7fafc;
        color: #263244;
        padding: 0;
      }

      .vault-prompt__primary {
        flex: 1 1 auto;
        background: #2563eb;
        color: #ffffff;
        box-shadow: 0 8px 16px rgba(37, 99, 235, 0.18);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .vault-prompt__primary:hover {
        background: #1d4ed8;
      }
    `;

    promptShadow.append(style);
    document.documentElement.append(promptHost);

    return promptShadow;
  }

  function positionSavePrompt(anchor = activeCredentialSnapshot?.passwordInput) {
    if (!promptHost || !anchor || !document.documentElement.contains(anchor)) {
      return;
    }

    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const width = clamp(rect.width, 270, Math.min(360, window.innerWidth - margin * 2));
    const left = clamp(rect.left, margin, window.innerWidth - width - margin);
    let top = rect.bottom + 7;

    if (top + 92 > window.innerHeight && rect.top > 98) {
      top = rect.top - 92;
    }

    promptHost.style.left = `${Math.round(left)}px`;
    promptHost.style.top = `${Math.round(Math.max(margin, top))}px`;
    promptHost.style.width = `${Math.round(width)}px`;
  }

  function hideSavePrompt() {
    activePromptKey = "";
    activeCredentialSnapshot = null;
    promptHost?.remove();
    promptHost = null;
    promptShadow = null;
  }

  function setPromptStatus(message, kind = "info") {
    const status = promptShadow?.querySelector("[data-prompt-status]");

    if (!status) {
      return;
    }

    status.textContent = message;
    status.dataset.kind = kind;
  }

  async function saveActivePromptCredential() {
    if (!activeCredentialSnapshot) {
      return;
    }

    const saveButton = promptShadow?.querySelector("[data-prompt-save]");
    const dismissButton = promptShadow?.querySelector("[data-prompt-dismiss]");

    saveButton.disabled = true;
    dismissButton.disabled = true;
    setPromptStatus("正在保存到 Light Vault...", "info");

    try {
      const response = await sendRuntimeMessage({
        type: "SAVE_CAPTURED_CREDENTIAL",
        payload: {
          origin: activeCredentialSnapshot.origin,
          username: activeCredentialSnapshot.username,
          password: activeCredentialSnapshot.password
        }
      });

      if (response?.ok) {
        savedPromptKey = activePromptKey;
        setPromptStatus("已保存到密码库。", "success");
        window.setTimeout(hideSavePrompt, 900);
        return;
      }

      if (response?.reason === "LOCKED") {
        setPromptStatus("请先点击插件图标解锁，再回来保存。", "error");
      } else {
        setPromptStatus("保存失败，请稍后再试。", "error");
      }
    } catch (error) {
      setPromptStatus("扩展暂时无法保存，请重新加载插件后再试。", "error");
    } finally {
      if (saveButton.isConnected) {
        saveButton.disabled = false;
      }

      if (dismissButton.isConnected) {
        dismissButton.disabled = false;
      }
    }
  }

  function showSavePrompt(snapshot) {
    activeCredentialSnapshot = snapshot;
    activePromptKey = getPromptKey(snapshot);

    const shadow = ensurePromptShadow();
    const wrapper = document.createElement("section");
    const row = document.createElement("div");
    const status = document.createElement("p");
    const dismissButton = document.createElement("button");
    const saveButton = document.createElement("button");

    wrapper.className = "vault-prompt";
    row.className = "vault-prompt__row";
    status.className = "vault-prompt__status";
    dismissButton.className = "vault-prompt__dismiss";
    saveButton.className = "vault-prompt__primary";
    status.dataset.promptStatus = "";
    status.dataset.kind = "info";
    dismissButton.dataset.promptDismiss = "";
    saveButton.dataset.promptSave = "";

    status.textContent = `${snapshot.username} · ${snapshot.origin}`;
    dismissButton.textContent = "×";
    dismissButton.title = "关闭提示";
    saveButton.textContent = "在 Light Vault 中保存";

    dismissButton.addEventListener("click", () => {
      dismissedPromptKey = activePromptKey;
      hideSavePrompt();
    });
    saveButton.addEventListener("click", saveActivePromptCredential);

    row.append(saveButton, dismissButton);
    wrapper.append(row, status);
    shadow.replaceChildren(shadow.querySelector("style"), wrapper);
    positionSavePrompt(snapshot.passwordInput);
  }

  function maybeShowSavePrompt() {
    const snapshot = getCredentialSnapshot();

    if (!hasCredentialPair(snapshot)) {
      hideSavePrompt();
      return;
    }

    const promptKey = getPromptKey(snapshot);

    if (promptKey === dismissedPromptKey || promptKey === savedPromptKey) {
      return;
    }

    if (promptKey !== activePromptKey) {
      showSavePrompt(snapshot);
    } else {
      activeCredentialSnapshot = snapshot;
      positionSavePrompt(snapshot.passwordInput);
    }
  }

  function scheduleSavePromptCheck() {
    window.clearTimeout(promptTimerId);
    promptTimerId = window.setTimeout(maybeShowSavePrompt, 600);
  }

  function isCredentialInputEvent(event) {
    return event.target instanceof HTMLInputElement;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "READ_CREDENTIAL_FIELDS") {
      sendResponse(readCredentialFields());
      return;
    }

    if (message?.type === "FILL_CREDENTIAL_FIELDS") {
      sendResponse(fillCredentialFields(message.payload));
    }
  });

  document.addEventListener(
    "input",
    (event) => {
      if (isCredentialInputEvent(event)) {
        scheduleSavePromptCheck();
      }
    },
    true
  );
  document.addEventListener(
    "change",
    (event) => {
      if (isCredentialInputEvent(event)) {
        scheduleSavePromptCheck();
      }
    },
    true
  );
  document.addEventListener("focusout", scheduleSavePromptCheck, true);
  window.addEventListener("scroll", () => positionSavePrompt(), true);
  window.addEventListener("resize", () => positionSavePrompt());
})();
