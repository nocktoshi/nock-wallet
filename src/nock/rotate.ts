/** After a Sige import: SLH/Schnorr-sweep the imported seed onto the new wallet. */
import { deriveAccount, derivePqAccount } from "./address.js";
import { planSweep, sweepLegacyToPq, sweepPqWithSlh } from "./migrate.js";
import { sigeSpendEnabled } from "./sige.js";
import type { Digest } from "@nockchain/rose-ts";

export async function sweepImportedSeed(opts: {
  importedMnemonic: string;
  destLockRoot: Digest;
  lmsHeight?: 5 | 10;
}): Promise<{ legacyTx: string | null; pqTx: string | null }> {
  if (!sigeSpendEnabled()) {
    return { legacyTx: null, pqTx: null };
  }
  const old = deriveAccount(opts.importedMnemonic, 0);
  const oldPq = derivePqAccount(opts.importedMnemonic, 0, opts.lmsHeight ?? 10, 0);
  const plan = await planSweep(old.pkh, oldPq.firstName);
  let legacyTx: string | null = null;
  let pqTx: string | null = null;
  if (plan.legacyNotes.length > 0 && old.ext.privateKey) {
    legacyTx = await sweepLegacyToPq({
      senderPkh: old.pkh,
      privateKey: old.ext.privateKey,
      notes: plan.legacyNotes,
      destLockRoot: opts.destLockRoot,
    });
  }
  if (plan.pqNotes.length > 0) {
    pqTx = await sweepPqWithSlh({
      slot: oldPq.slot,
      notes: plan.pqNotes,
      destLockRoot: opts.destLockRoot,
    });
  }
  return { legacyTx, pqTx };
}
