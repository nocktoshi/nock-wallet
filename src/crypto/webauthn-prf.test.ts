import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPrfCredential,
  evaluatePrf,
  exactArrayBuffer,
  isActivationError,
  isPrfCapable,
} from "./webauthn-prf.js";

const calls: { op: "create" | "get"; options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions }[] = [];

function credential(opts: { raw?: Uint8Array; enabled?: boolean; first?: ArrayBuffer | null }) {
  const raw = opts.raw ?? new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]);
  return {
    rawId: exactArrayBuffer(raw),
    getClientExtensionResults: () => ({
      prf: {
        enabled: opts.enabled,
        results: opts.first ? { first: opts.first } : undefined,
      },
    }),
  };
}

function install(behavior: {
  onCreate: () => ReturnType<typeof credential> | null;
  onGet?: () => ReturnType<typeof credential> | null;
}) {
  calls.length = 0;
  vi.stubGlobal("window", {
    PublicKeyCredential: class {},
    location: { hostname: "nockwallet.io" },
  });
  vi.stubGlobal("navigator", {
    credentials: {
      create: async (req: CredentialCreationOptions) => {
        calls.push({ op: "create", options: req.publicKey! });
        return behavior.onCreate();
      },
      get: async (req: CredentialRequestOptions) => {
        calls.push({ op: "get", options: req.publicKey! });
        return behavior.onGet?.() ?? null;
      },
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Safari-safe WebAuthn PRF", () => {
  it("asks for the PRF secret during registration, as its own ArrayBuffers", async () => {
    const secret = exactArrayBuffer(new Uint8Array(32).fill(7));
    install({ onCreate: () => credential({ enabled: true, first: secret }) });

    const created = await createPrfCredential({ rpName: "Nock Wallet", userName: "Nock Wallet" });

    expect(isPrfCapable()).toBe(true);
    expect(created.prfSupported).toBe(true);
    expect(created.prfOutput).toEqual(new Uint8Array(32).fill(7));
    expect(calls).toHaveLength(1);
    const publicKey = calls[0].options as PublicKeyCredentialCreationOptions;
    expect(publicKey.challenge).toBeInstanceOf(ArrayBuffer);
    expect(publicKey.challenge.byteLength).toBe(32);
    expect(publicKey.user.id).toBeInstanceOf(ArrayBuffer);
    expect(publicKey.rp.id).toBe("nockwallet.io");
    const salt = (publicKey.extensions as { prf: { eval: { first: ArrayBuffer } } }).prf.eval.first;
    expect(salt).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(salt)).toBe("rose-web/prf/v1");
  });

  it("still accepts a passkey that only reports PRF support after a later get()", async () => {
    install({ onCreate: () => credential({ enabled: undefined, first: null }) });
    const created = await createPrfCredential({ rpName: "Nock Wallet", userName: "Nock Wallet" });
    expect(created.prfOutput).toBeNull();
    expect(created.prfSupported).toBe(true);
  });

  it("refuses an authenticator that explicitly disabled PRF", async () => {
    install({ onCreate: () => credential({ enabled: false, first: null }) });
    const created = await createPrfCredential({ rpName: "Nock Wallet", userName: "Nock Wallet" });
    expect(created.prfSupported).toBe(false);
    expect(created.prfOutput).toBeNull();
  });

  it("evaluates PRF with a copied credential id, not a view into a larger buffer", async () => {
    const id = new Uint8Array([1, 2, 3, 4]);
    const backing = new Uint8Array(16);
    backing.set(id, 4);
    const view = backing.subarray(4, 8);
    const secret = exactArrayBuffer(new Uint8Array(32).fill(3));
    install({
      onCreate: () => credential({}),
      onGet: () => credential({ raw: id, first: secret }),
    });

    const result = await evaluatePrf([view]);

    const request = calls[0].options as PublicKeyCredentialRequestOptions;
    const sent = request.allowCredentials?.[0].id as ArrayBuffer;
    expect(sent).toBeInstanceOf(ArrayBuffer);
    expect(sent.byteLength).toBe(4);
    expect(new Uint8Array(sent)).toEqual(id);
    expect(request.rpId).toBe("nockwallet.io");
    expect(result.output).toEqual(new Uint8Array(32).fill(3));
    expect(result.credentialId).toEqual(id);
  });

  it("recognizes Safari's refusal of a second prompt in the same tap", () => {
    expect(isActivationError(new DOMException("no", "NotAllowedError"))).toBe(true);
    expect(isActivationError(new Error("no"))).toBe(false);
  });
});
