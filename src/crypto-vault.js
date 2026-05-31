const STORAGE_KEY = "lightPasswordVault";
const SESSION_KEY = "lightPasswordVaultSession";
const VAULT_VERSION = 1;
const KDF_ITERATIONS = 250000;
export const SESSION_TIMEOUT_MS = 10 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function storageSet(items) {
  return new Promise((resolve) => chrome.storage.local.set(items, resolve));
}

function sessionGet(keys) {
  return new Promise((resolve) => chrome.storage.session.get(keys, resolve));
}

function sessionSet(items) {
  return new Promise((resolve) => chrome.storage.session.set(items, resolve));
}

function sessionRemove(keys) {
  return new Promise((resolve) => chrome.storage.session.remove(keys, resolve));
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function createEntryId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return bytesToBase64(randomBytes(16)).replaceAll("/", "_").replaceAll("+", "-");
}

async function deriveKey(masterPassword, salt, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(masterPassword),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations
    },
    keyMaterial,
    {
      name: "AES-GCM",
      length: 256
    },
    true,
    ["encrypt", "decrypt"]
  );
}

async function exportVaultKey(key) {
  return bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

async function importVaultKey(keyData) {
  return crypto.subtle.importKey(
    "raw",
    base64ToBytes(keyData),
    {
      name: "AES-GCM",
      length: 256
    },
    true,
    ["encrypt", "decrypt"]
  );
}

async function encryptJson(key, value) {
  const iv = randomBytes(12);
  const plaintext = encoder.encode(JSON.stringify(value));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv
      },
      key,
      plaintext
    )
  );

  return {
    iv: bytesToBase64(iv),
    data: bytesToBase64(ciphertext)
  };
}

async function decryptJson(key, encryptedValue) {
  const iv = base64ToBytes(encryptedValue.iv);
  const ciphertext = base64ToBytes(encryptedValue.data);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv
    },
    key,
    ciphertext
  );

  return JSON.parse(decoder.decode(plaintext));
}

async function getVaultRecord() {
  const result = await storageGet(STORAGE_KEY);
  return result[STORAGE_KEY] ?? null;
}

function normalizeVault(vault) {
  return {
    version: vault.version ?? VAULT_VERSION,
    createdAt: vault.createdAt ?? Date.now(),
    updatedAt: vault.updatedAt ?? Date.now(),
    entries: Array.isArray(vault.entries) ? vault.entries : []
  };
}

export async function hasVault() {
  return Boolean(await getVaultRecord());
}

export async function startUnlockedSession(key) {
  const now = Date.now();

  await sessionSet({
    [SESSION_KEY]: {
      keyData: await exportVaultKey(key),
      lastActivityAt: now,
      expiresAt: now + SESSION_TIMEOUT_MS
    }
  });
}

export async function keepUnlockedSessionAlive() {
  const result = await sessionGet(SESSION_KEY);
  const session = result[SESSION_KEY];
  const now = Date.now();

  if (!session?.keyData || !session.expiresAt || session.expiresAt <= now) {
    await clearUnlockedSession();
    return false;
  }

  await sessionSet({
    [SESSION_KEY]: {
      ...session,
      lastActivityAt: now,
      expiresAt: now + SESSION_TIMEOUT_MS
    }
  });

  return true;
}

export async function getUnlockedSessionExpiresAt() {
  const result = await sessionGet(SESSION_KEY);
  const session = result[SESSION_KEY];
  const now = Date.now();

  if (!session?.keyData || !session.expiresAt || session.expiresAt <= now) {
    await clearUnlockedSession();
    return 0;
  }

  return session.expiresAt;
}

export async function restoreUnlockedSession() {
  const result = await sessionGet(SESSION_KEY);
  const session = result[SESSION_KEY];
  const now = Date.now();

  if (!session?.keyData || !session.expiresAt || session.expiresAt <= now) {
    await clearUnlockedSession();
    return null;
  }

  try {
    const record = await getVaultRecord();

    if (!record) {
      await clearUnlockedSession();
      return null;
    }

    const key = await importVaultKey(session.keyData);
    const vault = normalizeVault(await decryptJson(key, record.vault));
    await keepUnlockedSessionAlive();

    return {
      key,
      vault
    };
  } catch (error) {
    await clearUnlockedSession();
    return null;
  }
}

export async function clearUnlockedSession() {
  await sessionRemove(SESSION_KEY);
}

export async function initializeVault(masterPassword) {
  const salt = randomBytes(16);
  const key = await deriveKey(masterPassword, salt, KDF_ITERATIONS);
  const now = Date.now();
  const vault = {
    version: VAULT_VERSION,
    createdAt: now,
    updatedAt: now,
    entries: []
  };
  const encryptedVault = await encryptJson(key, vault);

  await storageSet({
    [STORAGE_KEY]: {
      schemaVersion: 1,
      kdf: {
        name: "PBKDF2",
        hash: "SHA-256",
        iterations: KDF_ITERATIONS,
        salt: bytesToBase64(salt)
      },
      vault: encryptedVault
    }
  });

  return {
    key,
    vault
  };
}

export async function unlockVault(masterPassword) {
  const record = await getVaultRecord();

  if (!record) {
    throw new Error("VAULT_NOT_INITIALIZED");
  }

  try {
    const key = await deriveKey(
      masterPassword,
      base64ToBytes(record.kdf.salt),
      record.kdf.iterations
    );
    const vault = normalizeVault(await decryptJson(key, record.vault));

    return {
      key,
      vault
    };
  } catch (error) {
    throw new Error("INVALID_MASTER_PASSWORD");
  }
}

export async function saveVault(key, vault) {
  const record = await getVaultRecord();

  if (!record) {
    throw new Error("VAULT_NOT_INITIALIZED");
  }

  const nextVault = normalizeVault({
    ...vault,
    updatedAt: Date.now()
  });
  const encryptedVault = await encryptJson(key, nextVault);

  await storageSet({
    [STORAGE_KEY]: {
      ...record,
      vault: encryptedVault
    }
  });

  return nextVault;
}

export function buildEntry({ id, origin, username, password, createdAt }) {
  const now = Date.now();

  return {
    id: id || createEntryId(),
    origin: normalizeOrigin(origin),
    username: username.trim(),
    password,
    createdAt: createdAt || now,
    updatedAt: now
  };
}

export function normalizeOrigin(origin) {
  const value = origin.trim();

  try {
    return new URL(value).origin;
  } catch (error) {
    throw new Error("INVALID_ORIGIN");
  }
}

export function originFromUrl(url) {
  try {
    const parsedUrl = new URL(url);

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return "";
    }

    return parsedUrl.origin;
  } catch (error) {
    return "";
  }
}

export function findEntriesForOrigin(vault, origin) {
  return vault.entries
    .filter((entry) => entry.origin === origin)
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

export function filterEntries(vault, query) {
  const normalizedQuery = query.trim().toLowerCase();
  const entries = [...vault.entries].sort((left, right) => right.updatedAt - left.updatedAt);

  if (!normalizedQuery) {
    return entries;
  }

  return entries.filter((entry) => {
    return (
      entry.origin.toLowerCase().includes(normalizedQuery) ||
      entry.username.toLowerCase().includes(normalizedQuery)
    );
  });
}

export async function upsertEntry(key, vault, entryInput) {
  const entry = buildEntry(entryInput);
  const nextEntries = [...vault.entries];
  const index = nextEntries.findIndex((item) => item.id === entry.id);

  if (index >= 0) {
    nextEntries[index] = {
      ...entry,
      createdAt: nextEntries[index].createdAt
    };
  } else {
    const duplicateIndex = nextEntries.findIndex((item) => {
      return item.origin === entry.origin && item.username === entry.username;
    });

    if (duplicateIndex >= 0) {
      nextEntries[duplicateIndex] = {
        ...entry,
        id: nextEntries[duplicateIndex].id,
        createdAt: nextEntries[duplicateIndex].createdAt
      };
    } else {
      nextEntries.push(entry);
    }
  }

  return saveVault(key, {
    ...vault,
    entries: nextEntries
  });
}

export async function deleteEntry(key, vault, entryId) {
  return saveVault(key, {
    ...vault,
    entries: vault.entries.filter((entry) => entry.id !== entryId)
  });
}
