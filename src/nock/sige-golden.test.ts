// @vitest-environment node
/**
 * Wallet E2E golden: apple 24-word seed → derive → journaled LMS spend → SLH.
 * Production SLH is hedged, so only deterministic SLH bytes are golden.
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  TxBuilder,
  bytesToHex,
  derivePqSlotFromMnemonic,
  hashSpendV1SigHash,
  hexToBytes,
  isWitnessSpend,
  lmsVerify,
  pqkMsg,
  purePqkLockFromKeys,
  slhSignDeterministic,
  slhSignHedged,
  slhVerify,
  spendsV1ApplyWitness,
  txEngineSettingsV1BythosDefault,
  type NoteV1,
  type Nicks,
} from "@nockchain/rose-ts";
import { deriveAccount, derivePqAccount } from "./address.js";
import { validateMnemonic } from "../crypto/mnemonic.js";
import { randomBytes } from "../crypto/webcrypto.js";
import type { PrfMaterial } from "../crypto/vault.js";
import { WalletStore } from "../wallet/wallet.js";
import { clearStoredWallet } from "../wallet/storage.js";
import {
  resetJournalLockForTests,
  signLmsPersistBeforeRelease,
} from "../wallet/lms-journal.js";

interface SlotGolden {
  height: 5 | 10;
  idx: number;
  lmsPk: string;
  slhPk: string;
  lockRoot: string;
  firstName: string;
  katMsg: string;
  lmsQ0Sig: string;
  slhDetSig: string;
  spend: {
    noteAssets: string;
    amount: string;
    fee: string;
    sigHash: string;
    msg: string;
    lmsQ: number;
    sig: string;
  };
}

interface Golden {
  mnemonic: string;
  passphrase: string;
  account0Pkh: string;
  h5: SlotGolden;
  h10: SlotGolden;
}

const golden = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "fixtures/sige-apple-golden.json"),
    "utf8"
  )
) as Golden;

const KEY: PrfMaterial = {
  credentialId: randomBytes(16),
  prfOutput: randomBytes(32),
  label: "Passkey 1",
};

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

beforeEach(async () => {
  await clearStoredWallet();
  resetJournalLockForTests();
});

describe("Sige apple-seed wallet golden", () => {
  it("accepts the checksummed apple phrase", () => {
    expect(validateMnemonic(golden.mnemonic)).toBe(true);
    expect(
      validateMnemonic(
        "apple apple apple apple apple apple apple apple apple apple apple apple"
      )
    ).toBe(false);
  });

  it("creates an H10 wallet whose identity matches the golden copy", async () => {
    const w = new WalletStore();
    await w.create(golden.mnemonic, KEY, {
      autoLockMinutes: 0,
      origin: "created",
      lmsHeight: 10,
    });
    const acct = w.getActiveAccount();
    expect(acct.pkh).toBe(golden.account0Pkh);
    expect(acct.lockRoot).toBe(golden.h10.lockRoot);
    expect(acct.firstName).toBe(golden.h10.firstName);
    expect(w.isLmsLocked()).toBe(false);

    const derived = derivePqAccount(golden.mnemonic, 0, 10, 0, golden.passphrase);
    expect(derived.idx).toBe(golden.h10.idx);
    expect(bytesToHex(derived.slot.lms.publicKey)).toBe(golden.h10.lmsPk);
    expect(bytesToHex(derived.slot.slh.publicKey)).toBe(golden.h10.slhPk);
    expect(deriveAccount(golden.mnemonic, 0, golden.passphrase).pkh).toBe(
      golden.account0Pkh
    );

    const slot = w.getPqSlot(0);
    const kat = await signLmsPersistBeforeRelease(
      slot.lms,
      slot.acct,
      slot.idx,
      hexToBytes(golden.h10.katMsg)
    );
    expect(kat.q).toBe(0);
    expect(bytesToHex(kat.sig)).toBe(golden.h10.lmsQ0Sig);
    expect(lmsVerify(slot.lms.publicKey, kat.sig, hexToBytes(golden.h10.katMsg))).toBe(
      true
    );
  }, 60_000);

  it("journal-signs the golden H10 LMS spend and matches the checked-in bytes", async () => {
    const w = new WalletStore();
    await w.create(golden.mnemonic, KEY, {
      autoLockMinutes: 0,
      origin: "created",
      lmsHeight: 10,
    });
    const slot = w.getPqSlot(0);
    const built = purePqkLockFromKeys(slot.lms.publicKey, slot.slh.publicKey);
    const builder = new TxBuilder(txEngineSettingsV1BythosDefault());
    builder.simpleSpendToLock(
      [dummyNote(slot.firstName, golden.h10.spend.noteAssets)],
      [{ lock: built.lock, lock_sp_index: 0 }],
      built.root,
      golden.h10.spend.amount as Nicks,
      null,
      built.root,
      false
    );
    const unsigned = builder.allSpends()[0]!;
    expect(hashSpendV1SigHash(unsigned.spend)).toBe(golden.h10.spend.sigHash);
    const msg = pqkMsg(golden.h10.spend.sigHash);
    expect(bytesToHex(msg)).toBe(golden.h10.spend.msg);

    const journaled = await signLmsPersistBeforeRelease(
      slot.lms,
      slot.acct,
      slot.idx,
      msg
    );
    expect(journaled.q).toBe(golden.h10.spend.lmsQ);
    expect(bytesToHex(journaled.sig)).toBe(golden.h10.spend.sig);
    builder.signPqk(slot, "lms", () => journaled.q);
    builder.validate();
    expect(String(builder.curFee())).toBe(golden.h10.spend.fee);
    const tx = builder.build();
    const spend = spendsV1ApplyWitness(tx.spends, tx.witness_data)[0]![1];
    if (!isWitnessSpend(spend)) throw new Error("expected witness spend");
    expect(spend.witness.pqk_map![0]![1].sig).toBe(golden.h10.spend.sig);
    expect(lmsVerify(slot.lms.publicKey, journaled.sig, msg)).toBe(true);

    const retry = await signLmsPersistBeforeRelease(
      slot.lms,
      slot.acct,
      slot.idx,
      msg
    );
    expect(retry.q).toBe(journaled.q);
    expect(bytesToHex(retry.sig)).toBe(golden.h10.spend.sig);
  }, 60_000);

  it("matches golden H5 identity and deterministic SLH, while hedged SLH still verifies", async () => {
    const slot = derivePqSlotFromMnemonic(
      golden.mnemonic,
      0,
      0,
      5,
      golden.passphrase
    );
    expect(slot.lockRoot).toBe(golden.h5.lockRoot);
    expect(slot.firstName).toBe(golden.h5.firstName);
    const msg = hexToBytes(golden.h5.katMsg);
    const det = slhSignDeterministic(slot.slh.secretKey, msg);
    expect(bytesToHex(det)).toBe(golden.h5.slhDetSig);
    expect(slhVerify(slot.slh.publicKey, det, msg)).toBe(true);

    const hedged = slhSignHedged(slot.slh.secretKey, msg);
    expect(slhVerify(slot.slh.publicKey, hedged, msg)).toBe(true);
    expect(bytesToHex(hedged)).not.toBe(golden.h5.slhDetSig);
  }, 60_000);

  it("import of the apple phrase fail-closes LMS", async () => {
    const w = new WalletStore();
    await w.importMnemonic(golden.mnemonic, KEY, {
      autoLockMinutes: 0,
      lmsHeight: 10,
    });
    expect(w.isLmsLocked()).toBe(true);
    expect(w.getActiveAccount().lockRoot).toBe(golden.h10.lockRoot);
    const slot = w.getPqSlot(0);
    await expect(
      signLmsPersistBeforeRelease(
        slot.lms,
        slot.acct,
        slot.idx,
        hexToBytes(golden.h10.katMsg)
      )
    ).rejects.toThrow(/locked/);
  }, 60_000);
});
