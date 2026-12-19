/** SLH-DSA signing off the UI thread. */
import { slhSignHedged } from "@nockchain/rose-ts";

export interface SlhSignRequest {
  id: number;
  secretKey: Uint8Array;
  msg: Uint8Array;
}

self.onmessage = (event: MessageEvent<SlhSignRequest>) => {
  const { id, secretKey, msg } = event.data;
  try {
    const sig = slhSignHedged(secretKey, msg);
    (self as unknown as Worker).postMessage({ id, sig });
  } catch (e) {
    (self as unknown as Worker).postMessage({
      id,
      error: e instanceof Error ? e.message : String(e),
    });
  }
};
