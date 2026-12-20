import { afterEach, describe, it, expect, vi } from "vitest";
import {
  parsePqRecipient,
  setSigeUserEnabled,
  sigeBroadcastAllowed,
  sigeGates,
  sigeSpendEnabled,
  sigeUserEnabled,
} from "./sige.js";

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
}

describe("Sige activation gates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps mainnet PQ receive/send off by default", () => {
    const g = sigeGates();
    expect(g.mainnet).toBe(false);
    expect(sigeSpendEnabled()).toBe(false);
  });

  it("turns PQ signing on from the local Settings toggle", () => {
    stubStorage();
    expect(sigeUserEnabled()).toBe(false);
    setSigeUserEnabled(true);
    expect(sigeUserEnabled()).toBe(true);
    expect(sigeSpendEnabled()).toBe(true);
    expect(sigeBroadcastAllowed()).toBe(true);
    setSigeUserEnabled(false);
    expect(sigeSpendEnabled()).toBe(false);
    expect(sigeBroadcastAllowed()).toBe(false);
  });

  it("parses the provisional pq: recipient prefix", () => {
    expect(parsePqRecipient("pq:abc")).toBe("abc");
    expect(parsePqRecipient("abc")).toBeNull();
  });
});
