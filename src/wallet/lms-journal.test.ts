// @vitest-environment node
import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";
import {
  bytesToHex,
  derivePqSlotFromMnemonic,
  pqkMsg,
} from "@nockchain/rose-ts";
import { deriveAccount } from "../nock/address.js";
import { clearStoredWallet, loadLmsJournal, saveLmsJournal } from "./storage.js";
import {
  ensureJournalOnUnlock,
  journalLmsLocked,
  remainingLeaves,
  remainingStatefulLeaves,
  resetJournalLockForTests,
  signLmsPersistBeforeRelease,
  writeCreatedJournal,
  writeRestoredJournal,
} from "./lms-journal.js";

const FIXED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

beforeEach(async () => {
  await clearStoredWallet();
  resetJournalLockForTests();
});

describe("LMS journal", () => {
  it("create enables LMS; restore locks it", async () => {
    await writeCreatedJournal();
    expect(await journalLmsLocked()).toBe(false);
    await writeRestoredJournal();
    expect(await journalLmsLocked()).toBe(true);
  });

  it("missing journal on unlock fail-closes LMS", async () => {
    expect(await loadLmsJournal()).toBeNull();
    const j = await ensureJournalOnUnlock();
    expect(j.lmsLocked).toBe(true);
    expect(j.origin).toBe("restored");
    expect(await journalLmsLocked()).toBe(true);
  });

  it("persist-before-release signs, retries the same bytes, and refuses restore", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
    const msg = pqkMsg(deriveAccount(FIXED, 0).pkh);
    const a = await signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msg);
    expect(a.q).toBe(0);
    const b = await signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msg);
    expect(b.q).toBe(0);
    expect([...b.sig]).toEqual([...a.sig]);
    expect(await remainingLeaves(0, slot.idx, 5)).toBe(31);

    const msg2 = pqkMsg(deriveAccount(FIXED, 1).pkh);
    const c = await signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msg2);
    expect(c.q).toBe(1);

    await writeRestoredJournal();
    await expect(
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msg2)
    ).rejects.toThrow(/locked/);
  });

  it("crash between reserve and persist re-signs only the recorded message", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
    const msg = pqkMsg(deriveAccount(FIXED, 0).pkh);
    const { bytesToHex } = await import("@nockchain/rose-ts");
    await saveLmsJournal({
      v: 1,
      origin: "created",
      lmsLocked: false,
      slots: {
        [`0:${slot.idx}:5`]: {
          acct: 0,
          idx: slot.idx,
          height: 5,
          lmsPkHex: bytesToHex(slot.lms.publicKey),
          nextQ: 0,
          opened: [],
          memo: {},
          pending: { q: 0, msgHex: bytesToHex(msg) },
        },
      },
    });
    const signed = await signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msg);
    expect(signed.q).toBe(0);

    const other = pqkMsg(deriveAccount(FIXED, 1).pkh);
    await saveLmsJournal({
      v: 1,
      origin: "created",
      lmsLocked: false,
      slots: {
        [`0:${slot.idx}:5`]: {
          acct: 0,
          idx: slot.idx,
          height: 5,
          lmsPkHex: bytesToHex(slot.lms.publicKey),
          nextQ: 1,
          opened: [0],
          memo: {},
          pending: { q: 1, msgHex: bytesToHex(msg) },
        },
      },
    });
    await expect(
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, other)
    ).rejects.toThrow(/pending mismatch/);
    expect(await journalLmsLocked()).toBe(true);
  });

  it("serializes concurrent signs onto distinct leaves", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
    const a = pqkMsg(deriveAccount(FIXED, 0).pkh);
    const b = pqkMsg(deriveAccount(FIXED, 1).pkh);
    const [sa, sb] = await Promise.all([
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, a),
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, b),
    ]);
    expect(new Set([sa.q, sb.q]).size).toBe(2);
  });

  it("rejects a journal whose stored LMS pubkey does not match the derived key", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
    await saveLmsJournal({
      v: 1,
      origin: "created",
      lmsLocked: false,
      slots: {
        [`0:${slot.idx}:5`]: {
          acct: 0,
          idx: slot.idx,
          height: 5,
          lmsPkHex: "00".repeat(56),
          nextQ: 0,
          opened: [],
          memo: {},
        },
      },
    });
    await expect(
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, pqkMsg(deriveAccount(FIXED, 0).pkh))
    ).rejects.toThrow(/public key/);
  });

  it("starts with the H5 and H10 stateful budgets", async () => {
    await writeCreatedJournal();
    expect(await remainingStatefulLeaves(0, 0, 5)).toBe(30);
    expect(await remainingStatefulLeaves(0, 0, 10)).toBe(1000);
    expect(await remainingLeaves(0, 0, 5)).toBe(32);
    expect(await remainingLeaves(0, 0, 10)).toBe(1024);
  });

  it("stops new H5 LMS signs at 30 and keeps the unused buffer leaves", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
    const msgAt = (i: number) => pqkMsg(deriveAccount(FIXED, i).pkh);
    for (let i = 0; i < 30; i++) {
      const signed = await signLmsPersistBeforeRelease(
        slot.lms,
        0,
        slot.idx,
        msgAt(i)
      );
      expect(signed.q).toBe(i);
    }
    expect(await remainingStatefulLeaves(0, slot.idx, 5)).toBe(0);
    expect(await remainingLeaves(0, slot.idx, 5)).toBe(2);

    const retry = await signLmsPersistBeforeRelease(
      slot.lms,
      0,
      slot.idx,
      msgAt(0)
    );
    expect(retry.q).toBe(0);

    await expect(
      signLmsPersistBeforeRelease(slot.lms, 0, slot.idx, msgAt(30))
    ).rejects.toThrow(/budget exhausted/);
  }, 30_000);

  it("refuses a new H10 LMS sign once 1000 leaves are used", async () => {
    await writeCreatedJournal();
    const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 10);
    await saveLmsJournal({
      v: 1,
      origin: "created",
      lmsLocked: false,
      slots: {
        [`0:${slot.idx}:10`]: {
          acct: 0,
          idx: slot.idx,
          height: 10,
          lmsPkHex: bytesToHex(slot.lms.publicKey),
          nextQ: 1000,
          opened: [],
          memo: {},
        },
      },
    });
    expect(await remainingStatefulLeaves(0, slot.idx, 10)).toBe(0);
    expect(await remainingLeaves(0, slot.idx, 10)).toBe(24);
    await expect(
      signLmsPersistBeforeRelease(
        slot.lms,
        0,
        slot.idx,
        pqkMsg(deriveAccount(FIXED, 0).pkh)
      )
    ).rejects.toThrow(/budget exhausted/);
  }, 60_000);
});
