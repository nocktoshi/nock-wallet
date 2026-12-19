import { sigeSpendEnabled } from "../../nock/sige.js";

/** Warn when PQ spends have fallen back to SLH-DSA. */
export function LmsBudgetWarning({
  locked,
  exhausted,
}: {
  locked?: boolean;
  exhausted?: boolean;
}) {
  if (!sigeSpendEnabled()) return null;
  if (exhausted) {
    return (
      <p className="warn-text">
        This account has exhausted its stateful LMS signatures. PQ transactions
        now use SLH-DSA, so fees are about 3× higher. Add a new account from
        this seed and send the funds there. The recovery phrase stays the same.
      </p>
    );
  }
  if (locked) {
    return (
      <p className="warn-text">
        LMS is locked for this seed. PQ transactions use SLH-DSA, so fees are
        about 3× higher. Forget this wallet and re-import your recovery phrase
        to sweep funds onto a new seed.
      </p>
    );
  }
  return null;
}
