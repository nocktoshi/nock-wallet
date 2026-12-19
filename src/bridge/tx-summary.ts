/**
 * Decode a dApp-supplied NockchainTx into reviewable figures for the approval
 * popup, so the user isn't blind-signing. Outputs that pay the address being
 * spent are change. Anything else is value leaving the wallet. rose-ts has no
 * local recipient-pkh extractor, so addresses are not shown.
 */
import {
  lockFromList,
  lockRootHash,
  nockchainTxToRawTx,
  rawTxTotalFees,
  rawTxV1CalcId,
  type NockchainTx,
} from "@nockchain/rose-ts";

export interface TxOutputLine {
  amountNicks: bigint;
  /** "Change" returns to an address this transaction spends. "Payment" does not. */
  label: string;
}

export interface TxSummary {
  txId: string | null;
  feeNicks: bigint | null;
  outputs: TxOutputLine[];
  /** Value that does not come back to an input address, including the fee. */
  leavingNicks: bigint | null;
  /** Every output returns to an address the transaction spends. */
  changeOnly: boolean;
  /** True when output notes decoded; false → show the "couldn't decode" warning. */
  decoded: boolean;
}

function seedLock(lockRoot: unknown): string | null {
  if (typeof lockRoot === "string") return lockRoot;
  try {
    return lockRootHash(lockRoot as never);
  } catch {
    return null;
  }
}

function inputLockRoots(raw: ReturnType<typeof nockchainTxToRawTx>): Set<string> {
  const roots = new Set<string>();
  for (const [, spend] of raw.spends) {
    if (spend.tag !== 1 && spend.tag !== 2) continue;
    const proofRoot = spend.witness?.lock_merkle_proof?.proof?.root;
    if (typeof proofRoot === "string" && proofRoot) roots.add(proofRoot);
    const condition = spend.witness?.lock_merkle_proof?.spend_condition;
    if (condition) {
      try {
        const list = Array.isArray(condition) ? condition : [condition];
        roots.add(lockRootHash(lockFromList(list as never)));
      } catch {
        /* condition shape is not a lock we can hash */
      }
    }
  }
  return roots;
}

/** Best-effort, never throws — degrades to {decoded:false} on any failure. */
export function summarizeTx(tx: NockchainTx): TxSummary {
  let txId: string | null = null;
  let feeNicks: bigint | null = null;
  let outputs: TxOutputLine[] = [];
  let decoded = false;
  let changeOnly = false;

  try {
    const raw = nockchainTxToRawTx(tx);
    feeNicks = BigInt(String(rawTxTotalFees(raw)));
    txId = rawTxV1CalcId(raw);
    const inputs = inputLockRoots(raw);
    const lines: TxOutputLine[] = [];
    for (const [, spend] of raw.spends) {
      for (const seed of spend.seeds ?? []) {
        const lock = seedLock(seed.lock_root);
        const change = lock != null && inputs.has(lock);
        lines.push({
          amountNicks: BigInt(seed.gift),
          label: change ? "Change" : "Payment",
        });
      }
    }
    outputs = lines;
    decoded = true;
    changeOnly = lines.length > 0 && lines.every((line) => line.label === "Change");
  } catch {
    /* fee/outputs unavailable */
  }

  const payment = outputs
    .filter((line) => line.label !== "Change")
    .reduce((sum, line) => sum + line.amountNicks, 0n);
  const leaving =
    decoded && feeNicks != null ? payment + feeNicks : decoded ? payment : null;

  return {
    txId,
    feeNicks,
    outputs,
    leavingNicks: leaving,
    changeOnly,
    decoded,
  };
}
