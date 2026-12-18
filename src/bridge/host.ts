/**
 * Wallet-side bridge host. `BridgeHost` is a framework-agnostic approval queue
 * (testable without windows); `attachBridgeHost` wires it to a real window's
 * postMessage; `executeBridgeMethod` performs the approved action with the
 * unlocked wallet. The popup is the trust boundary: every request carries the
 * requesting origin, and signing only happens after explicit user approval.
 */
import {
  PrivateKey,
  TxBuilder,
  txEngineSettingsV1BythosDefault,
  signMessage,
  publicKeyToHex,
  publicKeyFromBeBytes,
  nockchainTxToRawTx,
  rawTxFromProtobuf,
  rawTxToProtobuf,
  rawTxV1ToNockchainTx,
  type NockchainTx,
} from "@nockchain/rose-ts";
import {
  isBridgeMessage,
  type BridgeMethod,
  type BridgeReady,
  type BridgeResponse,
} from "./protocol.js";
import type { WalletStore } from "../wallet/wallet.js";

export interface PendingRequest {
  id: string;
  method: BridgeMethod;
  params: unknown;
  /** Origin of the requesting dApp (shown in the approval UI). */
  origin: string;
}

type Reply = (resp: BridgeResponse) => void;

/**
 * dApps often send a transaction rebuilt from the raw protobuf. That form has
 * the witness, but its display input list is empty, and `fromNockchainTx`
 * rejects it as InvalidSpendCondition. The witness already carries the spend
 * condition, so sign from the raw transaction instead.
 */
function signingBuilder(tx: NockchainTx): TxBuilder {
  const settings = txEngineSettingsV1BythosDefault();
  const inputs = tx.display?.inputs;
  const listed = inputs && "inputs" in inputs && Array.isArray(inputs.inputs) ? inputs.inputs.length : 0;
  if (listed > 0) return TxBuilder.fromNockchainTx(tx, settings);
  return TxBuilder.fromRawTx(nockchainTxToRawTx(tx), settings);
}

export class BridgeHost {
  private queue: { req: PendingRequest; reply: Reply }[] = [];
  private listeners = new Set<() => void>();

  enqueue(req: PendingRequest, reply: Reply): void {
    this.queue.push({ req, reply });
    this.emit();
  }

  /** The request currently awaiting approval (FIFO). */
  current(): PendingRequest | null {
    return this.queue[0]?.req ?? null;
  }

  pendingCount(): number {
    return this.queue.length;
  }

  approve(id: string, result: unknown): void {
    this.settle(id, { ok: true, result });
  }

  reject(id: string, error: string): void {
    this.settle(id, { ok: false, error });
  }

  /** Reject everything (e.g. popup closing). */
  rejectAll(error: string): void {
    for (const { req } of [...this.queue]) this.settle(req.id, { ok: false, error });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private settle(id: string, partial: Omit<BridgeResponse, "__roseBridge" | "kind" | "id">): void {
    const idx = this.queue.findIndex((q) => q.req.id === id);
    if (idx === -1) return;
    const [entry] = this.queue.splice(idx, 1);
    entry.reply({ __roseBridge: 1, kind: "response", id, ...partial });
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Wire a host to a window: listen for requests, signal readiness to the opener. */
export function attachBridgeHost(host: BridgeHost, win: Window = window): () => void {
  const onMessage = (event: MessageEvent) => {
    const d = event.data;
    if (!isBridgeMessage(d) || d.kind !== "request") return;
    const source = event.source as WindowProxy | null;
    // Only accept requests from the window that opened this popup (the dApp).
    // Stops any other window/iframe with a handle from injecting requests; the
    // origin is still shown and every action is explicitly user-approved.
    if (!source || source !== win.opener) return;
    const origin = event.origin;
    host.enqueue({ id: d.id, method: d.method, params: d.params, origin }, (resp) =>
      source.postMessage(resp, origin)
    );
  };
  win.addEventListener("message", onMessage);

  // Tell the opener we're ready to receive requests. The ready ping carries no
  // secret; the SDK validates it came from the wallet origin.
  const opener = win.opener as WindowProxy | null;
  if (opener) {
    const ready: BridgeReady = { __roseBridge: 1, kind: "ready" };
    opener.postMessage(ready, "*");
  }

  return () => win.removeEventListener("message", onMessage);
}

/** Perform an approved request with the unlocked wallet. */
export async function executeBridgeMethod(
  method: BridgeMethod,
  params: unknown,
  wallet: WalletStore
): Promise<unknown> {
  const active = wallet.getActiveAccount(); // throws if locked
  const ext = wallet.getExtendedKey(active.index);
  if (!ext.privateKey) throw new Error("This account cannot sign (no private key)");

  switch (method) {
    case "nock_connect":
      return { pkh: active.pkh, address: active.pkh };

    case "nock_signMessage": {
      const message = (params as { message?: unknown } | null)?.message;
      if (typeof message !== "string") throw new Error("signMessage requires a string message");
      const signature = signMessage(ext.privateKey, message);
      return {
        signature,
        publicKey: publicKeyToHex(publicKeyFromBeBytes(ext.publicKey)),
      };
    }

    case "nock_signTx": {
      const tx = (params as { tx?: NockchainTx } | null)?.tx;
      if (!tx) throw new Error("signTx requires a transaction");
      const builder = signingBuilder(tx);
      await builder.sign(PrivateKey.fromBytes(ext.privateKey));
      return { tx: builder.build() };
    }

    case "nock_signRawTx": {
      const body = (Array.isArray(params) ? params[0] : params) as { rawTx?: unknown } | null;
      if (!body?.rawTx) throw new Error("signRawTx requires a raw transaction");
      const tx = rawTxV1ToNockchainTx(rawTxFromProtobuf(body.rawTx as never));
      const builder = signingBuilder(tx);
      await builder.sign(PrivateKey.fromBytes(ext.privateKey));
      return rawTxToProtobuf(nockchainTxToRawTx(builder.build()));
    }

    default:
      throw new Error(`Unsupported method: ${method}`);
  }
}

export function approvalTx(req: PendingRequest): NockchainTx | undefined {
  if (req.method === "nock_signTx") {
    return (req.params as { tx?: NockchainTx } | null)?.tx;
  }
  if (req.method === "nock_signRawTx") {
    try {
      const body = (Array.isArray(req.params) ? req.params[0] : req.params) as {
        rawTx?: unknown;
      } | null;
      if (!body?.rawTx) return undefined;
      return rawTxV1ToNockchainTx(rawTxFromProtobuf(body.rawTx as never));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Human-readable summary of a request for the approval UI. */
export function describeRequest(req: PendingRequest): { title: string; detail: string } {
  switch (req.method) {
    case "nock_connect":
      return { title: "Connect wallet", detail: "Share your account address with this site." };
    case "nock_signMessage":
      return {
        title: "Sign message",
        detail: String((req.params as { message?: unknown })?.message ?? ""),
      };
    case "nock_signTx":
    case "nock_signRawTx":
      return { title: "Sign transaction", detail: "Approve a Nockchain transaction for signing." };
    default:
      return { title: req.method, detail: "" };
  }
}
