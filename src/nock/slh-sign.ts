/** Hedged SLH-DSA sign in a Worker when available; falls back to in-process. */
import { slhSignHedged } from "@nockchain/rose-ts";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (sig: Uint8Array) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./pq-sign.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<{ id: number; sig?: Uint8Array; error?: string }>) => {
      const job = pending.get(event.data.id);
      if (!job) return;
      pending.delete(event.data.id);
      if (event.data.error) job.reject(new Error(event.data.error));
      else if (event.data.sig) job.resolve(event.data.sig);
      else job.reject(new Error("SLH worker returned no signature"));
    };
    return worker;
  } catch {
    return null;
  }
}

export async function slhSignOffthread(
  secretKey: Uint8Array,
  msg: Uint8Array
): Promise<Uint8Array> {
  const w = getWorker();
  if (!w) return slhSignHedged(secretKey, msg);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, secretKey, msg });
  });
}
