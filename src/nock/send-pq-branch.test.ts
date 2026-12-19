import { describe, expect, it, vi } from "vitest";
import {
  derivePqSlotFromMnemonic,
  type NoteV1,
  type Nicks,
} from "@nockchain/rose-ts";
import { choosePqBranch, prepareSend } from "./send.js";
import type { WalletNote } from "./balance.js";
import { deriveAccount } from "./address.js";

vi.mock("./sige.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sige.js")>();
  return {
    ...actual,
    sigeSpendEnabled: () => true,
  };
});

const FIXED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const dummyNote = (first: string, assets: string): NoteV1 => ({
  version: 1,
  origin_page: 1,
  name: {
    first: first as NoteV1["name"]["first"],
    last: first as NoteV1["name"]["last"],
  },
  note_data: [],
  assets: assets as Nicks,
});

function pqNote(first: string, assets: string): WalletNote {
  const note = dummyNote(first, assets);
  return { note, assets: BigInt(assets), scheme: "pqk" };
}

describe("choosePqBranch", () => {
  it("uses LMS while the budget can cover the inputs", () => {
    expect(choosePqBranch(false, 30, 1)).toBe("lms");
    expect(choosePqBranch(false, 2, 2)).toBe("lms");
  });

  it("uses SLH-DSA when locked, exhausted, or short of remaining leaves", () => {
    expect(choosePqBranch(true, 30, 1)).toBe("slh");
    expect(choosePqBranch(false, 0, 1)).toBe("slh");
    expect(choosePqBranch(false, 1, 2)).toBe("slh");
  });
});

describe("prepareSend PQ branch", () => {
  const slot = derivePqSlotFromMnemonic(FIXED, 0, 0, 5);
  const senderPkh = deriveAccount(FIXED, 0).pkh;

  it("selects LMS when the stateful budget remains", () => {
    const prepared = prepareSend({
      senderPkh,
      recipientLock: slot.lockRoot,
      amount: 1_000_000n,
      notes: [pqNote(slot.firstName, "10000000000")],
      pqSlot: slot,
      lmsLocked: false,
      lmsStatefulRemaining: 30,
    });
    expect(prepared.scheme).toBe("pqk");
    expect(prepared.pqBranch).toBe("lms");
  });

  it("selects SLH-DSA when the stateful budget is exhausted", () => {
    const lms = prepareSend({
      senderPkh,
      recipientLock: slot.lockRoot,
      amount: 1_000_000n,
      notes: [pqNote(slot.firstName, "10000000000")],
      pqSlot: slot,
      lmsLocked: false,
      lmsStatefulRemaining: 30,
    });
    const slh = prepareSend({
      senderPkh,
      recipientLock: slot.lockRoot,
      amount: 1_000_000n,
      notes: [pqNote(slot.firstName, "10000000000")],
      pqSlot: slot,
      lmsLocked: false,
      lmsStatefulRemaining: 0,
    });
    expect(slh.pqBranch).toBe("slh");
    expect(slh.fee).toBeGreaterThan(lms.fee * 2n);
    expect(slh.fee).toBeLessThan(lms.fee * 4n);
  });

  it("selects SLH-DSA when the spend needs more inputs than remaining LMS leaves", () => {
    const prepared = prepareSend({
      senderPkh,
      recipientLock: slot.lockRoot,
      amount: 5_000_000n,
      notes: [
        pqNote(slot.firstName, "4000000"),
        pqNote(slot.firstName, "20000000"),
      ],
      pqSlot: slot,
      lmsLocked: false,
      lmsStatefulRemaining: 1,
    });
    expect(prepared.inputs.length).toBeGreaterThan(1);
    expect(prepared.pqBranch).toBe("slh");
  });
});
