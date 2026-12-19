import { describe, it, expect } from "vitest";
import { parsePqRecipient, sigeGates, sigeSpendEnabled } from "./sige.js";

describe("Sige activation gates", () => {
  it("keeps mainnet PQ receive/send off by default", () => {
    const g = sigeGates();
    expect(g.mainnet).toBe(false);
    expect(sigeSpendEnabled()).toBe(false);
  });

  it("parses the provisional pq: recipient prefix", () => {
    expect(parsePqRecipient("pq:abc")).toBe("abc");
    expect(parsePqRecipient("abc")).toBeNull();
  });
});
