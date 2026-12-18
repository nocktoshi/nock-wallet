import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../crypto/webauthn-prf.js", () => ({
  isPrfCapable: () => true,
  createPrfCredential: vi.fn(),
  evaluatePrf: vi.fn(),
  evaluatePrfFor: vi.fn(),
  isActivationError: (err: unknown) =>
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    (err.name === "NotAllowedError" || err.name === "SecurityError"),
}));

vi.mock("./wallet.js", () => ({
  wallet: {
    create: vi.fn(async () => {}),
    enrollPasskey: vi.fn(async () => {}),
    nextPasskeyLabel: () => "Passkey 2",
  },
  WalletStore: { enrolledCredentialIds: vi.fn(async () => []) },
}));

import { createPrfCredential, evaluatePrfFor } from "../crypto/webauthn-prf.js";
import { createWalletWithPasskey } from "./passkey.js";

const credentialId = new Uint8Array([1, 2, 3, 4]);
const activationError = () => new DOMException("cancelled", "NotAllowedError");

describe("passkey registration retry", () => {
  beforeEach(() => {
    vi.mocked(createPrfCredential).mockReset();
    vi.mocked(evaluatePrfFor).mockReset();
    vi.mocked(createPrfCredential).mockResolvedValue({
      credentialId,
      prfSupported: true,
      prfOutput: null,
    });
  });

  it("drops a cancelled second tap so the next attempt creates a new passkey", async () => {
    vi.mocked(evaluatePrfFor).mockRejectedValue(activationError());

    await expect(createWalletWithPasskey("phrase")).rejects.toThrow(/Tap the button again to finish/);
    expect(createPrfCredential).toHaveBeenCalledTimes(1);
    expect(evaluatePrfFor).toHaveBeenCalledTimes(1);

    await expect(createWalletWithPasskey("phrase")).rejects.toThrow(/create a new passkey/);
    expect(createPrfCredential).toHaveBeenCalledTimes(1);
    expect(evaluatePrfFor).toHaveBeenCalledTimes(2);

    vi.mocked(evaluatePrfFor).mockResolvedValue(new Uint8Array(32));
    await createWalletWithPasskey("phrase");
    expect(createPrfCredential).toHaveBeenCalledTimes(2);
    expect(evaluatePrfFor).toHaveBeenCalledTimes(3);
  });
});
