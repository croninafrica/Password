import {
  originFromUrl,
  restoreUnlockedSession,
  upsertEntry
} from "./crypto-vault.js";

async function saveCapturedCredential(payload, sender) {
  const origin = originFromUrl(sender.url || sender.tab?.url || payload.origin || "");

  if (!origin) {
    return {
      ok: false,
      reason: "UNSUPPORTED_PAGE"
    };
  }

  if (!payload.username?.trim() || !payload.password) {
    return {
      ok: false,
      reason: "EMPTY_CREDENTIAL"
    };
  }

  const session = await restoreUnlockedSession();

  if (!session) {
    return {
      ok: false,
      reason: "LOCKED"
    };
  }

  const nextVault = await upsertEntry(session.key, session.vault, {
    origin,
    username: payload.username,
    password: payload.password
  });

  return {
    ok: true,
    entryCount: nextVault.entries.length
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "SAVE_CAPTURED_CREDENTIAL") {
    return false;
  }

  saveCapturedCredential(message.payload || {}, sender)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({
        ok: false,
        reason: error.message || "SAVE_FAILED"
      });
    });

  return true;
});
