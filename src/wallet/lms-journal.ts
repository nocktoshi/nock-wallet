/**
 * Persist-before-release LMS journal (Sige CAMERA-READY Part II §6.1).
 *
 * Any uncertainty fail-closes LMS. The journal lives beside the vault in
 * IndexedDB and is never synced. Cross-tab signing takes an exclusive Web Lock.
 */
import {
  bytesToHex,
  hexToBytes,
  lmsSelfVerify,
  lmsSign,
  type LmsHeight,
  type LmsKey,
} from "@nockchain/rose-ts";
import {
  loadLmsJournal,
  saveLmsJournal,
  type JournalRecord,
} from "./storage.js";

export type JournalOrigin = "created" | "restored";

export interface SlotJournal {
  acct: number;
  idx: number;
  height: LmsHeight;
  lmsPkHex: string;
  nextQ: number;
  opened: number[];
  /** `${q}:${msgHex}` → signature hex */
  memo: Record<string, string>;
  pending?: { q: number; msgHex: string };
}

export interface LmsJournal {
  v: 1;
  origin: JournalOrigin;
  lmsLocked: boolean;
  slots: Record<string, SlotJournal>;
}

/**
 * Usable LMS signatures before new PQ spends switch to SLH-DSA.
 * Leaves a buffer under the tree size (H5: 32, H10: 1024).
 */
export const LMS_STATEFUL_LIMIT: Record<LmsHeight, number> = {
  5: 30,
  10: 1000,
};

export function lmsLeafCount(height: LmsHeight): number {
  return 1 << height;
}

export function lmsStatefulLimit(height: LmsHeight): number {
  return LMS_STATEFUL_LIMIT[height];
}

const LOCK_NAME = "nock-lms-journal";

let memoryLock: Promise<void> = Promise.resolve();

async function withJournalLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) {
    return locks.request(LOCK_NAME, { mode: "exclusive" }, fn);
  }
  let release: () => void = () => {};
  const prev = memoryLock;
  memoryLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

const slotKey = (acct: number, idx: number, height: LmsHeight): string =>
  `${acct}:${idx}:${height}`;

const memoKey = (q: number, msgHex: string): string => `${q}:${msgHex}`;

function emptyJournal(origin: JournalOrigin, lmsLocked: boolean): LmsJournal {
  return { v: 1, origin, lmsLocked, slots: {} };
}

function asJournal(raw: JournalRecord | null): LmsJournal | null {
  if (!raw || raw.v !== 1) return null;
  if (raw.origin !== "created" && raw.origin !== "restored") return null;
  if (typeof raw.lmsLocked !== "boolean") return null;
  if (!raw.slots || typeof raw.slots !== "object") return null;
  return raw as LmsJournal;
}

async function persist(journal: LmsJournal): Promise<void> {
  await saveLmsJournal(journal);
  const confirmed = asJournal(await loadLmsJournal());
  if (!confirmed) throw new Error("LMS journal write could not be confirmed");
}

export async function readJournal(): Promise<LmsJournal | null> {
  return asJournal(await loadLmsJournal());
}

/** Create path: this browser generated the phrase. LMS starts enabled. */
export async function writeCreatedJournal(): Promise<void> {
  await withJournalLock(async () => {
    await persist(emptyJournal("created", false));
  });
}

/** Import / missing / corrupt journal: lock LMS before any PQ spend. */
export async function writeRestoredJournal(): Promise<void> {
  await withJournalLock(async () => {
    await persist(emptyJournal("restored", true));
  });
}

/**
 * Unlock is not restore. If the vault exists but the journal is missing or
 * corrupt, fail closed: treat as restore and lock LMS.
 */
export async function ensureJournalOnUnlock(): Promise<LmsJournal> {
  return withJournalLock(async () => {
    const current = asJournal(await loadLmsJournal());
    if (current) return current;
    const locked = emptyJournal("restored", true);
    await persist(locked);
    return locked;
  });
}

export async function journalLmsLocked(): Promise<boolean> {
  const j = await readJournal();
  if (!j) return true;
  return j.lmsLocked || j.origin === "restored";
}

export async function remainingLeaves(
  acct: number,
  idx: number,
  height: LmsHeight
): Promise<number> {
  const j = await readJournal();
  const slot = j?.slots[slotKey(acct, idx, height)];
  const total = lmsLeafCount(height);
  if (!slot) return total;
  return Math.max(0, total - slot.nextQ);
}

/** Unused LMS signatures still allowed before the SLH-DSA fallback. */
export async function remainingStatefulLeaves(
  acct: number,
  idx: number,
  height: LmsHeight
): Promise<number> {
  const j = await readJournal();
  const slot = j?.slots[slotKey(acct, idx, height)];
  const used = slot?.nextQ ?? 0;
  return Math.max(0, lmsStatefulLimit(height) - used);
}

function bindSlot(
  journal: LmsJournal,
  acct: number,
  idx: number,
  height: LmsHeight,
  lmsPkHex: string
): SlotJournal {
  const key = slotKey(acct, idx, height);
  const existing = journal.slots[key];
  if (existing) {
    if (existing.lmsPkHex !== lmsPkHex) {
      throw new Error("LMS journal public key does not match derived key");
    }
    return existing;
  }
  const slot: SlotJournal = {
    acct,
    idx,
    height,
    lmsPkHex,
    nextQ: 0,
    opened: [],
    memo: {},
  };
  journal.slots[key] = slot;
  return slot;
}

/**
 * Persist-before-release LMS sign. Returns the signature only after it is
 * durable. Exact retry of the same bytes returns the stored signature.
 */
export async function signLmsPersistBeforeRelease(
  key: LmsKey,
  acct: number,
  idx: number,
  msg: Uint8Array
): Promise<{ q: number; sig: Uint8Array }> {
  return withJournalLock(async () => {
    const journal = asJournal(await loadLmsJournal());
    if (!journal) throw new Error("LMS journal missing; LMS is locked");
    if (journal.lmsLocked || journal.origin === "restored") {
      throw new Error("LMS is locked after restore; spend with SLH-DSA");
    }
    const pkHex = bytesToHex(key.publicKey);
    const slot = bindSlot(journal, acct, idx, key.height, pkHex);
    const msgHex = bytesToHex(msg);
    const nLeaves = 1 << key.height;

    if (slot.pending) {
      if (slot.pending.msgHex !== msgHex) {
        journal.lmsLocked = true;
        await persist(journal);
        throw new Error(
          "LMS journal pending mismatch; LMS locked. Recover with SLH-DSA."
        );
      }
      const q = slot.pending.q;
      const stored = slot.memo[memoKey(q, msgHex)];
      if (stored) {
        slot.pending = undefined;
        await persist(journal);
        return { q, sig: hexToBytes(stored) };
      }
      const sig = lmsSign(key, q, msg);
      if (!lmsSelfVerify(key, q, msg, sig)) {
        throw new Error("LMS self-verify failed");
      }
      slot.memo[memoKey(q, msgHex)] = bytesToHex(sig);
      slot.pending = undefined;
      if (!slot.opened.includes(q)) slot.opened.push(q);
      slot.nextQ = Math.max(slot.nextQ, q + 1);
      await persist(journal);
      return { q, sig };
    }

    for (const [k, sigHex] of Object.entries(slot.memo)) {
      if (k.endsWith(`:${msgHex}`)) {
        const q = Number(k.slice(0, k.indexOf(":")));
        return { q, sig: hexToBytes(sigHex) };
      }
    }

    const statefulLimit = lmsStatefulLimit(key.height);
    if (slot.nextQ >= statefulLimit || slot.nextQ >= nLeaves) {
      throw new Error("LMS stateful budget exhausted; spend with SLH-DSA");
    }

    const q = slot.nextQ;
    slot.pending = { q, msgHex };
    await persist(journal);

    const sig = lmsSign(key, q, msg);
    if (!lmsSelfVerify(key, q, msg, sig)) {
      throw new Error("LMS self-verify failed");
    }
    slot.memo[memoKey(q, msgHex)] = bytesToHex(sig);
    slot.pending = undefined;
    slot.opened.push(q);
    slot.nextQ = q + 1;
    await persist(journal);
    return { q, sig };
  });
}

/** Test helper: drop in-memory lock chain. */
export function resetJournalLockForTests(): void {
  memoryLock = Promise.resolve();
}
