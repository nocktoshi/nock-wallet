/**
 * Dual-stack migration: sweep Cheetah `%pkh` notes onto a Sige `%2` lock, and
 * after restore SLH-spend `%2` notes onto a newly created seed.
 *
 * Swaps stay on Cheetah HTLCs until a PQ HTLC layout is specified.
 */
import {
  PrivateKey,
  TxBuilder,
  lockFromList,
  nockchainTxToRawTx,
  pkhSingle,
  purePqkLockFromKeys,
  rawTxV1CalcId,
  spendConditionNewPkh,
  txEngineSettingsV1BythosDefault,
  type Digest,
  type Nicks,
  type PqSlot,
  isWitnessSpend,
  slhVerify,
  bytesToHex,
  hashSpendV1SigHash,
  pqkMsg,
  witnessWithPqkSignature,
} from "@nockchain/rose-ts";
import { fetchBalance, type WalletNote } from "./balance.js";
import { makeRpcClient } from "../rpc/client.js";
import { assertSigeBroadcastAllowed, sigeSpendEnabled } from "./sige.js";
import { slhSignOffthread } from "./slh-sign.js";

export interface SweepPlan {
  legacyNotes: WalletNote[];
  pqNotes: WalletNote[];
  legacyTotal: bigint;
  pqTotal: bigint;
}

export async function planSweep(
  pkh: Digest,
  pqFirstName?: Digest
): Promise<SweepPlan> {
  const bal = await fetchBalance(pkh, pqFirstName);
  return {
    legacyNotes: bal.notes.filter((n) => n.scheme === "pkh"),
    pqNotes: bal.notes.filter((n) => n.scheme === "pqk"),
    legacyTotal: bal.legacyTotal,
    pqTotal: bal.pqTotal,
  };
}

/** Sign v1 `%pkh` spends with Cheetah and pay to the `%2` lock root. */
export async function sweepLegacyToPq(opts: {
  senderPkh: Digest;
  privateKey: Uint8Array;
  notes: WalletNote[];
  destLockRoot: Digest;
}): Promise<string | null> {
  if (!sigeSpendEnabled()) {
    throw new Error("PQ sweep is gated until Sige activation");
  }
  assertSigeBroadcastAllowed();
  if (opts.notes.length === 0) return null;
  const settings = txEngineSettingsV1BythosDefault();
  const builder = new TxBuilder(settings);
  const lock = {
    lock: lockFromList([spendConditionNewPkh(pkhSingle(opts.senderPkh))]),
    lock_sp_index: 0,
  };
  // Gift 1 nick to dest; refund lock is also dest, so leftover after fee lands
  // on the same `%2` lock. That is a full sweep.
  builder.simpleSpendToLock(
    opts.notes.map((n) => n.note),
    opts.notes.map(() => lock),
    opts.destLockRoot,
    "1" as Nicks,
    null,
    opts.destLockRoot,
    false
  );
  await builder.sign(PrivateKey.fromBytes(opts.privateKey));
  const tx = builder.build();
  const txId = rawTxV1CalcId(nockchainTxToRawTx(tx));
  await makeRpcClient().sendTransaction(tx);
  return txId;
}

/** SLH-spend restored `%2` notes to a new seed's lock. Never LMS-signs. */
export async function sweepPqWithSlh(opts: {
  slot: PqSlot;
  notes: WalletNote[];
  destLockRoot: Digest;
}): Promise<string | null> {
  if (!sigeSpendEnabled()) {
    throw new Error("PQ sweep is gated until Sige activation");
  }
  assertSigeBroadcastAllowed();
  if (opts.notes.length === 0) return null;
  const settings = txEngineSettingsV1BythosDefault();
  const builder = new TxBuilder(settings);
  const built = purePqkLockFromKeys(opts.slot.lms.publicKey, opts.slot.slh.publicKey);
  const lock = { lock: built.lock, lock_sp_index: 1 };
  builder.simpleSpendToLock(
    opts.notes.map((n) => n.note),
    opts.notes.map(() => lock),
    opts.destLockRoot,
    "1" as Nicks,
    null,
    opts.destLockRoot,
    false
  );
  for (const sb of builder.allSpends()) {
    if (!isWitnessSpend(sb.spend)) continue;
    const msg = pqkMsg(hashSpendV1SigHash(sb.spend));
    const sig = await slhSignOffthread(opts.slot.slh.secretKey, msg);
    if (!slhVerify(opts.slot.slh.publicKey, sig, msg)) {
      throw new Error("SLH sweep self-verify failed");
    }
    sb.spend.witness = witnessWithPqkSignature(sb.spend.witness, [
      opts.slot.hSlh,
      {
        alg: "slh-sha",
        pk: bytesToHex(opts.slot.slh.publicKey),
        sig: bytesToHex(sig),
      },
    ]);
    sb.spend.tag = 2;
  }
  const tx = builder.build();
  const txId = rawTxV1CalcId(nockchainTxToRawTx(tx));
  await makeRpcClient().sendTransaction(tx);
  return txId;
}

/** Estimate SLH recovery fee words for the restore wizard. */
export function estimateSlhSweepFeeNicks(inputCount: number, costPerWord = 2n): bigint {
  // SLH witness ~7856 B plus lock proof; conservative 1200 words per input.
  return costPerWord * 1200n * BigInt(Math.max(1, inputCount));
}
