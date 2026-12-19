/** Balance + note fetching. Dual-stack: Cheetah first-name today; after Sige
 * activation also query the PQ first-name. */
import { noteFromProtobuf, type Digest, type Note } from "@nockchain/rose-ts";
import { makeRpcClient } from "../rpc/client.js";
import { firstNameForPkh } from "./address.js";
import { sigeSpendEnabled } from "./sige.js";

export interface WalletNote {
  note: Note;
  assets: bigint;
  scheme: "pkh" | "pqk";
}

export interface BalanceResult {
  notes: WalletNote[];
  total: bigint;
  blockId?: string;
  height: bigint;
  legacyTotal: bigint;
  pqTotal: bigint;
}

function noteAssets(note: Note): bigint {
  const a = (note as { assets?: string }).assets;
  return a != null ? BigInt(a) : 0n;
}

async function fetchByFirstName(
  firstName: Digest,
  scheme: "pkh" | "pqk"
): Promise<{ notes: WalletNote[]; height: bigint; blockId?: string }> {
  const client = makeRpcClient();
  let balance;
  try {
    balance = await client.getBalanceByFirstName(firstName);
  } catch (e) {
    if (e instanceof Error && /empty response from server/i.test(e.message)) {
      return { notes: [], height: 0n };
    }
    throw e;
  }

  const notes: WalletNote[] = [];
  for (const entry of balance.notes ?? []) {
    if (!entry.note) continue;
    const note = noteFromProtobuf(entry.note as never);
    notes.push({ note, assets: noteAssets(note), scheme });
  }
  return {
    notes,
    blockId: balance.block_id,
    height: BigInt(balance.height || ""),
  };
}

/** Fetch + decode spendable notes for `pkh`, sorted largest-first (fewest inputs). */
export async function fetchBalance(
  pkh: Digest,
  pqFirstName?: Digest
): Promise<BalanceResult> {
  const legacy = await fetchByFirstName(firstNameForPkh(pkh), "pkh");
  let pqNotes: WalletNote[] = [];
  let height = legacy.height;
  let blockId = legacy.blockId;
  if (sigeSpendEnabled() && pqFirstName) {
    const pq = await fetchByFirstName(pqFirstName, "pqk");
    pqNotes = pq.notes;
    if (pq.height > height) {
      height = pq.height;
      blockId = pq.blockId;
    }
  }
  const notes = [...legacy.notes, ...pqNotes];
  notes.sort((a, b) => (a.assets > b.assets ? -1 : a.assets < b.assets ? 1 : 0));
  const legacyTotal = legacy.notes.reduce((s, n) => s + n.assets, 0n);
  const pqTotal = pqNotes.reduce((s, n) => s + n.assets, 0n);
  return {
    notes,
    total: legacyTotal + pqTotal,
    blockId,
    height,
    legacyTotal,
    pqTotal,
  };
}
