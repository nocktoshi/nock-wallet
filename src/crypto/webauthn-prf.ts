/**
 * WebAuthn PRF (CTAP2 hmac-secret) — a touch-gated secret used as a vault
 * unlock method. A passkey or YubiKey returns a deterministic 32-byte output
 * for (credential, salt); we import it as an AES key to wrap the vault DEK.
 * Nockchain signing still happens in JS after unlock.
 *
 * Safari (18+, Touch ID / Face ID / iCloud Keychain), Chrome, and Edge all
 * support this. Safari only allows one WebAuthn call per tap, so registration
 * asks for the PRF output inside `create()`. Security keys that cannot evaluate
 * during registration fall back to a second `get()`, which Safari may require
 * a fresh tap for.
 */

import { randomBytes } from "./webcrypto.js";

/** Fixed app salt. One stable salt lets a single get() with several
 * allowCredentials return a usable output for whichever key the user taps.
 * Do not change these bytes: existing vaults are wrapped under this salt. */
const PRF_SALT = new TextEncoder().encode("rose-web/prf/v1");

/** Best-effort capability check. Real PRF support is only known after enroll. */
export function isPrfCapable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    !!navigator.credentials?.create
  );
}

type PrfClientResults = {
  prf?: { enabled?: boolean; results?: { first?: BufferSource } };
};

/** Safari reads the whole underlying buffer of a view, so every WebAuthn
 * byte string has to be its own ArrayBuffer. */
export function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

function bytesFrom(source: BufferSource): Uint8Array | null {
  if (source instanceof ArrayBuffer) {
    return source.byteLength > 0 ? new Uint8Array(source) : null;
  }
  if (source instanceof Uint8Array) {
    return source.byteLength > 0 ? new Uint8Array(exactArrayBuffer(source)) : null;
  }
  return null;
}

function prfOutputOf(cred: PublicKeyCredential): Uint8Array | null {
  const first = (cred.getClientExtensionResults() as PrfClientResults).prf?.results?.first;
  return first ? bytesFrom(first) : null;
}

function prfEnabled(cred: PublicKeyCredential): boolean | undefined {
  return (cred.getClientExtensionResults() as PrfClientResults).prf?.enabled;
}

/** Register a credential and, when the authenticator can, its PRF output. */
export async function createPrfCredential(opts: {
  rpName: string;
  userName: string;
}): Promise<{ credentialId: Uint8Array; prfSupported: boolean; prfOutput: Uint8Array | null }> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: exactArrayBuffer(randomBytes(32)),
      // Pin rp.id to the exact host (the WebAuthn default, so existing
      // credentials still verify) — a sibling subdomain cannot use them.
      rp: { name: opts.rpName, id: window.location.hostname },
      user: {
        id: exactArrayBuffer(randomBytes(16)),
        name: opts.userName,
        displayName: opts.userName,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256
        { type: "public-key", alg: -257 }, // RS256
      ],
      // No authenticatorAttachment: platform passkeys (Touch ID, Face ID,
      // Windows Hello) and roaming security keys are both allowed.
      // residentKey "preferred" makes platform credentials discoverable.
      // userVerification "required" binds unlock to a biometric or PIN.
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      attestation: "none",
      timeout: 60_000,
      // eval during create is one ceremony. Safari will not allow a second
      // credentials.get() until the user taps again.
      extensions: {
        prf: { eval: { first: exactArrayBuffer(PRF_SALT) } },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Passkey registration was cancelled");

  const output = prfOutputOf(cred);
  const enabled = prfEnabled(cred);
  return {
    credentialId: new Uint8Array(cred.rawId),
    // `enabled: false` is an authenticator that refused PRF. A missing flag
    // with no output still gets a get() attempt — Safari sometimes omits it.
    prfSupported: output != null || enabled !== false,
    prfOutput: output,
  };
}

/**
 * Evaluate the PRF for one of `allowCredentialIds`. Returns which credential
 * responded and its output. One tap, even with several enrolled keys.
 */
export async function evaluatePrf(
  allowCredentialIds: Uint8Array[]
): Promise<{ credentialId: Uint8Array; output: Uint8Array }> {
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: exactArrayBuffer(randomBytes(32)),
      rpId: window.location.hostname,
      allowCredentials: allowCredentialIds.map((id) => ({
        type: "public-key" as const,
        id: exactArrayBuffer(id),
      })),
      userVerification: "required",
      timeout: 60_000,
      extensions: {
        prf: { eval: { first: exactArrayBuffer(PRF_SALT) } },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("Passkey prompt was cancelled");

  const output = prfOutputOf(assertion);
  if (!output) {
    throw new Error(
      "This passkey didn't return an unlock secret. Try Touch ID, Face ID, Windows Hello, or a FIDO2 security key."
    );
  }
  return { credentialId: new Uint8Array(assertion.rawId), output };
}

/** PRF output for a single just-registered credential. */
export async function evaluatePrfFor(credentialId: Uint8Array): Promise<Uint8Array> {
  const { output } = await evaluatePrf([credentialId]);
  return output;
}

/** Safari (and some other browsers) refuse a second WebAuthn call in the same tap. */
export function isActivationError(err: unknown): boolean {
  return (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    (err.name === "NotAllowedError" || err.name === "SecurityError")
  );
}
