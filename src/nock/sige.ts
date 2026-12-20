/**
 * Sige activation gates. Mainnet `%2` receive/send stays off until consensus
 * publishes noun layout, `H_act`, and RPC support. Testnet can be enabled
 * independently so the stack can be exercised before freeze.
 */
import { readEnv } from "../env.js";

export interface SigeGateState {
  nounLayout: boolean;
  hAct: string | undefined;
  rpc: boolean;
  testnet: boolean;
  mainnet: boolean;
  enabled: boolean;
}

const USER_SIGE_KEY = "nock.sige.signing";

export function sigeGates(): SigeGateState {
  const nounLayout = readEnv("VITE_SIGE_NOUN_LAYOUT") === "1";
  const hAct = readEnv("VITE_SIGE_H_ACT");
  const rpc = readEnv("VITE_SIGE_RPC") === "1";
  const testnet = readEnv("VITE_SIGE_TESTNET") === "1";
  const mainnet =
    readEnv("VITE_SIGE_MAINNET") === "1" && nounLayout && rpc && Boolean(hAct);
  return {
    nounLayout,
    hAct,
    rpc,
    testnet,
    mainnet,
    enabled: testnet || mainnet || sigeUserEnabled(),
  };
}

/** Local Settings toggle. Off until the user turns post-quantum signing on. */
export function sigeUserEnabled(): boolean {
  try {
    return localStorage.getItem(USER_SIGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setSigeUserEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(USER_SIGE_KEY, "1");
    else localStorage.removeItem(USER_SIGE_KEY);
  } catch {
    /* ignore */
  }
}

/** True when this build may show PQ receive addresses and broadcast `%2` spends. */
export function sigeSpendEnabled(): boolean {
  return sigeGates().enabled;
}

export function sigeBroadcastAllowed(): boolean {
  const g = sigeGates();
  if (g.testnet || sigeUserEnabled()) return true;
  return g.mainnet;
}

export function assertSigeBroadcastAllowed(): void {
  if (!sigeBroadcastAllowed()) {
    throw new Error(
      "Sige %2 spends are gated until consensus noun layout, H_act, and RPC support are published. Test on a Sige test network first."
    );
  }
}

/** Provisional recipient encoding until consensus names a public PQ address. */
export const PQ_RECIPIENT_PREFIX = "pq:";

export function parsePqRecipient(raw: string): string | null {
  const t = raw.trim();
  if (!t.startsWith(PQ_RECIPIENT_PREFIX)) return null;
  const root = t.slice(PQ_RECIPIENT_PREFIX.length).trim();
  return root.length > 0 ? root : null;
}
