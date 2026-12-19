import type { Digest } from "@nockchain/rose-ts";
import type { EnvelopeVault } from "../crypto/vault.js";
import type { LmsHeight } from "@nockchain/rose-ts";

export type WalletOrigin = "created" | "restored";

/** Per-account metadata (names/styling/hidden aren't derivable from the seed). */
export interface AccountMeta {
  /** Stable id: derived accounts use SLIP-10 / PQ acct index (>=0); watch-only use negatives. */
  index: number;
  name: string;
  hidden?: boolean;
  /** UI accent color for the account icon. */
  color?: string;
  /** Watch-only (external/Ledger-held) account — view-only, cannot sign. */
  watchOnly?: boolean;
  /** Address for watch-only accounts (PKH today; lock root / first-name after Sige). */
  pkh?: string;
  /** Sige MA-1 resolved slot index. */
  pqIdx?: number;
  /** LMS height: 10 default, 5 advanced. */
  lmsHeight?: LmsHeight;
  lockRoot?: string;
  firstName?: string;
}

/** Secret payload sealed inside the encrypted vault. */
export interface VaultPayload {
  v: 1 | 2;
  /** Normalized BIP-39 mnemonic. */
  mnemonic: string;
  accounts: AccountMeta[];
  activeIndex: number;
  /** `created` = this browser generated the phrase; `restored` = import. */
  origin?: WalletOrigin;
  /** Fail-closed LMS lock. Missing journal also reads as locked. */
  lmsLocked?: boolean;
}

/** Non-secret wallet metadata stored in plaintext alongside the vault. */
export interface WalletMeta {
  v: 1;
  createdAt: number;
  /** Idle minutes before auto-lock; 0 = never. */
  autoLockMinutes: number;
}

/** The full record persisted in IndexedDB. */
export interface StoredWallet {
  vault: EnvelopeVault;
  meta: WalletMeta;
}

/** A configured unlock method (a passkey or YubiKey), for the settings UI. */
export interface UnlockMethod {
  id: string;
  type: "prf";
  label: string;
}

/** An account resolved against the unlocked seed (adds derived key + address). */
export interface UnlockedAccount extends AccountMeta {
  pkh: Digest;
  /** False for watch-only accounts. */
  canSign: boolean;
  lockRoot?: Digest;
  firstName?: Digest;
  lmsLocked?: boolean;
  lmsLeavesRemaining?: number;
}
