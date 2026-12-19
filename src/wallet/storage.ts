/** IndexedDB persistence for the wallet record and the LMS journal. */
import type { StoredWallet } from "./types.js";

const DB_NAME = "rose-web";
const DB_VERSION = 2;
const STORE = "wallet";
const JOURNAL_STORE = "lms-journal";
const KEY = "default";

export type JournalRecord = {
  v: number;
  origin: string;
  lmsLocked: boolean;
  slots: Record<string, unknown>;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(JOURNAL_STORE)) {
        db.createObjectStore(JOURNAL_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  });
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(storeName, mode, {
          durability: "strict",
        } as IDBTransactionOptions);
        const req = run(t.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("indexedDB tx failed"));
        t.oncomplete = () => db.close();
        t.onerror = () => reject(t.error ?? new Error("indexedDB tx failed"));
        t.onabort = () => reject(t.error ?? new Error("indexedDB tx aborted"));
      })
  );
}

export async function loadStoredWallet(): Promise<StoredWallet | null> {
  const v = await tx<StoredWallet | undefined>(STORE, "readonly", (s) => s.get(KEY));
  return v ?? null;
}

export function saveStoredWallet(w: StoredWallet): Promise<IDBValidKey> {
  return tx(STORE, "readwrite", (s) => s.put(w, KEY));
}

export function clearStoredWallet(): Promise<undefined> {
  return Promise.all([
    tx<undefined>(STORE, "readwrite", (s) => s.delete(KEY)),
    tx<undefined>(JOURNAL_STORE, "readwrite", (s) => s.delete(KEY)),
  ]).then(() => undefined);
}

export async function hasStoredWallet(): Promise<boolean> {
  return (await loadStoredWallet()) !== null;
}

export async function loadLmsJournal(): Promise<JournalRecord | null> {
  const v = await tx<JournalRecord | undefined>(JOURNAL_STORE, "readonly", (s) =>
    s.get(KEY)
  );
  return v ?? null;
}

export function saveLmsJournal(journal: JournalRecord): Promise<IDBValidKey> {
  return tx(JOURNAL_STORE, "readwrite", (s) => s.put(journal, KEY));
}

export function clearLmsJournal(): Promise<undefined> {
  return tx(JOURNAL_STORE, "readwrite", (s) => s.delete(KEY));
}

/* ── Kept-session wrapping key ────────────────────────────────────────────────
 * A non-extractable AES-GCM CryptoKey (structured-cloneable, so it lives in IDB)
 * that wraps the DEK for the "never auto-lock" refresh-survival path. Stored
 * under a separate key in the same object store — no schema change. */
const SESSION_WRAP_KEY = "session-wrap-key";

export function saveSessionWrapKey(key: CryptoKey): Promise<IDBValidKey> {
  return tx(STORE, "readwrite", (s) => s.put(key, SESSION_WRAP_KEY));
}

export async function loadSessionWrapKey(): Promise<CryptoKey | null> {
  const v = await tx<CryptoKey | undefined>(STORE, "readonly", (s) => s.get(SESSION_WRAP_KEY));
  return v ?? null;
}

export function clearSessionWrapKey(): Promise<undefined> {
  return tx(STORE, "readwrite", (s) => s.delete(SESSION_WRAP_KEY));
}
