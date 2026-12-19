/**
 * Passkey orchestrator — ties WebAuthn PRF to the (WebAuthn-free) WalletStore.
 * The wallet is passwordless: a passkey or YubiKey is the only unlock method,
 * and the recovery phrase is the backup. These helpers run the user-gesture
 * WebAuthn calls and hand raw PRF material to the store.
 */
import {
  isPrfCapable,
  createPrfCredential,
  evaluatePrf,
  evaluatePrfFor,
  isActivationError,
} from "../crypto/webauthn-prf.js";
import { toBase64 } from "../crypto/webcrypto.js";
import { wallet, WalletStore } from "./wallet.js";

const RP_NAME = "Nock Wallet";
const USER_NAME = "Nock Wallet";

/** Whether this browser/device can do WebAuthn PRF (passkey or YubiKey). */
export const isPasskeySupported = isPrfCapable;

const UNSUPPORTED =
  "This passkey can't unlock Nock Wallet. Try Touch ID, Face ID, Windows Hello, or a FIDO2 security key.";

const FINISH_TAP = "Passkey created. Tap the button again to finish securing it.";
const START_OVER = "Passkey setup didn't finish. Tap again to create a new passkey.";

/** Safari consumes the user gesture on create(), so a follow-up get() waits for another tap. */
let pending: { credentialId: Uint8Array; label: string } | null = null;

/** Register a new passkey and obtain its PRF output. Platform passkeys finish in one tap. */
async function provision(label: string) {
  if (pending) {
    try {
      const prfOutput = await evaluatePrfFor(pending.credentialId);
      const done = { credentialId: pending.credentialId, prfOutput, label: pending.label };
      pending = null;
      return done;
    } catch (err) {
      // A cancelled or rejected second tap must not stick. The next attempt
      // creates a new passkey instead of retrying this credential forever.
      pending = null;
      if (isActivationError(err)) throw new Error(START_OVER, { cause: err });
      throw err;
    }
  }

  const created = await createPrfCredential({ rpName: RP_NAME, userName: USER_NAME });
  if (created.prfOutput) {
    return { credentialId: created.credentialId, prfOutput: created.prfOutput, label };
  }
  if (!created.prfSupported) throw new Error(UNSUPPORTED);
  try {
    const prfOutput = await evaluatePrfFor(created.credentialId);
    return { credentialId: created.credentialId, prfOutput, label };
  } catch (err) {
    if (isActivationError(err)) {
      pending = { credentialId: created.credentialId, label };
      throw new Error(FINISH_TAP, { cause: err });
    }
    throw err;
  }
}

/** Create a new wallet secured by a freshly-registered passkey. */
export async function createWalletWithPasskey(
  mnemonic: string,
  opts?: { autoLockMinutes?: number; origin?: "created" | "restored"; lmsHeight?: 5 | 10 }
): Promise<void> {
  if (!isPrfCapable()) throw new Error(UNSUPPORTED);
  await wallet.create(mnemonic, await provision("Passkey 1"), opts);
}

/** Unlock the wallet with an enrolled passkey (one touch). */
export async function unlockWithPasskey(): Promise<void> {
  const ids = await WalletStore.enrolledCredentialIds();
  if (ids.length === 0) throw new Error("No passkey is enrolled for this wallet");
  const { credentialId, output } = await evaluatePrf(ids);
  await wallet.unlockWithPrf(credentialId, output);
}

/** Enroll an additional (backup) passkey while unlocked. */
export async function enrollPasskey(label?: string): Promise<void> {
  if (!isPrfCapable()) throw new Error(UNSUPPORTED);
  await wallet.enrollPasskey(await provision(label?.trim() || wallet.nextPasskeyLabel()));
}

/** Re-authenticate with a passkey tap (e.g. before revealing the phrase). */
export async function verifyPasskey(): Promise<boolean> {
  const ids = await WalletStore.enrolledCredentialIds();
  if (ids.length === 0) return false;
  try {
    const { credentialId } = await evaluatePrf(ids);
    const got = toBase64(credentialId);
    return ids.some((id) => toBase64(id) === got);
  } catch {
    return false;
  }
}
