/**
 * Send pipeline (pure rose-ts): coin-select → TxBuilder (auto fee) →
 * sign → RpcClient.sendTransaction → poll transactionAccepted.
 *
 * Dual-stack: Cheetah `%pkh` notes stay on Schnorr. After Sige activation,
 * `%2` notes sign with LMS (journaled) or SLH-DSA if LMS is locked or the
 * stateful budget is exhausted (H10: 1000, H5: 30).
 */
import {
  TxBuilder,
  txEngineSettingsV1BythosDefault,
  lockFromList,
  spendConditionNewPkh,
  pkhSingle,
  PrivateKey,
  nockchainTxToRawTx,
  rawTxV1CalcId,
  hashSpendV1SigHash,
  pqkMsg,
  purePqkLockFromKeys,
  isWitnessSpend,
  slhVerify,
  bytesToHex,
  witnessWithPqkSignature,
  type Digest,
  type LockRoot,
  type Nicks,
  type PqSlot,
  type TxLock,
} from "@nockchain/rose-ts";
import { makeRpcClient } from "../rpc/client.js";
import type { WalletNote } from "./balance.js";
import { signLmsPersistBeforeRelease } from "../wallet/lms-journal.js";
import { assertSigeBroadcastAllowed, sigeSpendEnabled } from "./sige.js";
import { slhSignOffthread } from "./slh-sign.js";

export interface PreparedSend {
  builder: TxBuilder;
  /** Input notes consumed. */
  inputs: WalletNote[];
  amount: bigint;
  fee: bigint;
  /** Change returned to sender (>= 0). */
  change: bigint;
  scheme: "pkh" | "pqk";
  pqBranch?: "lms" | "slh";
}

export interface SendInput {
  senderPkh: Digest;
  recipientPkh?: Digest;
  recipientLock?: LockRoot;
  amount: bigint;
  notes: WalletNote[];
  /** Explicit fee in nicks; omit/null for auto. */
  feeOverride?: bigint | null;
  memo?: string;
  pqSlot?: PqSlot;
  lmsLocked?: boolean;
  /** Unused LMS signatures still allowed under the stateful budget. */
  lmsStatefulRemaining?: number;
}

/**
 * LMS while the seed is unlocked and the selected inputs fit in the remaining
 * stateful budget. Otherwise the whole PQ spend uses SLH-DSA.
 */
export function choosePqBranch(
  lmsLocked: boolean | undefined,
  remaining: number | undefined,
  inputCount: number
): "lms" | "slh" {
  if (lmsLocked) return "slh";
  if (remaining != null && inputCount > remaining) return "slh";
  return "lms";
}

function pkhLock(pkh: Digest): TxLock {
  return { lock: lockFromList([spendConditionNewPkh(pkhSingle(pkh))]), lock_sp_index: 0 };
}

function pqLock(slot: PqSlot, branch: "lms" | "slh"): TxLock {
  const built = purePqkLockFromKeys(slot.lms.publicKey, slot.slh.publicKey);
  return { lock: built.lock, lock_sp_index: branch === "lms" ? 0 : 1 };
}

/** FIPS 205 SLH-DSA-SHA2-128s signature length. */
const SLH_SIG_LEN = 7856;

/** RFC 8554 LMS-SHA256-M32 / LMOTS W4 signature length. */
function lmsSigLen(height: number): number {
  return 4 + 4 + 32 + 32 * 67 + 4 + 32 * height;
}

/**
 * Unsigned PQ fee estimates assume an SLH-sized witness. Attach dummy
 * signatures of the real length so LMS spends pay the smaller LMS fee and
 * SLH spends pay about 3× that.
 */
function pqSignedFee(
  settings: ReturnType<typeof txEngineSettingsV1BythosDefault>,
  slot: PqSlot,
  notes: WalletNote[],
  branch: "lms" | "slh",
  recipientLock: LockRoot,
  amount: bigint,
  memo?: string
): Nicks {
  const probe = new TxBuilder(settings);
  const lock = pqLock(slot, branch);
  probe.simpleSpendToLock(
    notes.map((s) => s.note),
    notes.map(() => lock),
    recipientLock,
    String(amount) as Nicks,
    null,
    slot.lockRoot,
    false,
    memo ? { memo } : undefined
  );
  const sigLen = branch === "lms" ? lmsSigLen(slot.lms.height) : SLH_SIG_LEN;
  const dummy = "00".repeat(sigLen);
  const hpk = branch === "lms" ? slot.hLms : slot.hSlh;
  const pk = bytesToHex(
    branch === "lms" ? slot.lms.publicKey : slot.slh.publicKey
  );
  const alg = branch === "lms" ? "lms-sha" : "slh-sha";
  for (const sb of probe.allSpends()) {
    if (!isWitnessSpend(sb.spend)) continue;
    sb.spend.witness = witnessWithPqkSignature(sb.spend.witness, [
      hpk,
      { alg, pk, sig: dummy },
    ]);
    sb.spend.tag = 2;
  }
  return probe.calcFee();
}

function selectScheme(notes: WalletNote[], preferPq: boolean): "pkh" | "pqk" {
  const pq = notes.filter((n) => n.scheme === "pqk");
  const pkh = notes.filter((n) => n.scheme !== "pqk");
  if (preferPq && pq.length > 0) return "pqk";
  if (pkh.length > 0) return "pkh";
  if (pq.length > 0) return "pqk";
  throw new Error("No spendable notes");
}

/**
 * Build (unsigned) a spend, growing the input set largest-first (fewest inputs)
 * until it covers amount + fee.
 */
export function prepareSend(input: SendInput): PreparedSend {
  const { senderPkh, amount, notes, feeOverride, memo } = input;
  if (amount <= 0n) throw new Error("Amount must be greater than zero");
  if (notes.length === 0) throw new Error("No spendable notes");

  const preferPq = Boolean(input.recipientLock) && sigeSpendEnabled();
  const scheme = selectScheme(notes, preferPq);
  const pool = notes.filter((n) => (n.scheme ?? "pkh") === scheme);
  const settings = txEngineSettingsV1BythosDefault();

  const selected: WalletNote[] = [];
  for (const n of pool) {
    selected.push(n);
    const pqBranch: "lms" | "slh" | undefined =
      scheme === "pqk"
        ? choosePqBranch(
            input.lmsLocked,
            input.lmsStatefulRemaining,
            selected.length
          )
        : undefined;
    try {
      const builder = new TxBuilder(settings);
      if (scheme === "pkh") {
        if (!input.recipientPkh) {
          throw new Error("Cheetah sends require a PKH recipient");
        }
        const lock = pkhLock(senderPkh);
        builder.simpleSpend(
          selected.map((s) => s.note),
          selected.map(() => lock),
          input.recipientPkh,
          String(amount) as Nicks,
          feeOverride != null ? (String(feeOverride) as Nicks) : null,
          senderPkh,
          false,
          memo ? { memo } : undefined
        );
      } else {
        if (!input.pqSlot) throw new Error("PQ send requires a derived slot");
        if (!sigeSpendEnabled()) {
          throw new Error("Sige PQ sends are gated until activation");
        }
        const recipientLock = input.recipientLock ?? input.pqSlot.lockRoot;
        const branch = pqBranch ?? "lms";
        const lock = pqLock(input.pqSlot, branch);
        const pqFee =
          feeOverride != null
            ? (String(feeOverride) as Nicks)
            : pqSignedFee(
                settings,
                input.pqSlot,
                selected,
                branch,
                recipientLock,
                amount,
                memo
              );
        builder.simpleSpendToLock(
          selected.map((s) => s.note),
          selected.map(() => lock),
          recipientLock,
          String(amount) as Nicks,
          pqFee,
          input.pqSlot.lockRoot,
          false,
          memo ? { memo } : undefined
        );
      }
      const fee = BigInt(builder.curFee());
      const inputsTotal = selected.reduce((s, x) => s + x.assets, 0n);
      const change = inputsTotal - amount - fee;
      if (change < 0n) continue;
      return {
        builder,
        inputs: [...selected],
        amount,
        fee,
        change,
        scheme,
        pqBranch,
      };
    } catch (e) {
      if (e instanceof Error && /insufficient/i.test(e.message)) continue;
      throw e;
    }
  }
  throw new Error("Insufficient balance to cover amount + network fee");
}

async function signPqBuilder(
  builder: TxBuilder,
  slot: PqSlot,
  branch: "lms" | "slh"
): Promise<void> {
  for (const sb of builder.allSpends()) {
    if (!isWitnessSpend(sb.spend)) continue;
    if (branch === "lms") {
      const msg = pqkMsg(hashSpendV1SigHash(sb.spend));
      const { q } = await signLmsPersistBeforeRelease(
        slot.lms,
        slot.acct,
        slot.idx,
        msg
      );
      if (!sb.signPqk(slot, "lms", q)) throw new Error("LMS pqk sign failed");
    } else {
      if (!isWitnessSpend(sb.spend)) continue;
      const msg = pqkMsg(hashSpendV1SigHash(sb.spend));
      const sig = await slhSignOffthread(slot.slh.secretKey, msg);
      if (!slhVerify(slot.slh.publicKey, sig, msg)) {
        throw new Error("SLH self-verify failed");
      }
      sb.spend.witness = witnessWithPqkSignature(sb.spend.witness, [
        slot.hSlh,
        {
          alg: "slh-sha",
          pk: bytesToHex(slot.slh.publicKey),
          sig: bytesToHex(sig),
        },
      ]);
      sb.spend.tag = 2;
    }
  }
}

/** Sign the prepared spend and broadcast it. Returns the tx id (does not wait). */
export async function signAndBroadcast(
  prepared: PreparedSend,
  privateKeyBytes: Uint8Array,
  pqSlot?: PqSlot
): Promise<string> {
  const { builder } = prepared;
  if (prepared.scheme === "pqk") {
    if (!pqSlot) throw new Error("PQ send requires a derived slot");
    assertSigeBroadcastAllowed();
    await signPqBuilder(builder, pqSlot, prepared.pqBranch ?? "lms");
  } else {
    await builder.sign(PrivateKey.fromBytes(privateKeyBytes));
  }
  const tx = builder.build();
  const txId = rawTxV1CalcId(nockchainTxToRawTx(tx));
  await makeRpcClient().sendTransaction(tx);
  return txId;
}

/** Single check: has the node accepted this tx id? Never throws. */
export async function isTxAccepted(txId: string): Promise<boolean> {
  try {
    return await makeRpcClient().transactionAccepted(txId);
  } catch {
    return false;
  }
}

/** Poll until the node accepts the tx id, or the timeout elapses. */
export async function waitTxAccepted(txId: string, timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isTxAccepted(txId)) return true;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}
