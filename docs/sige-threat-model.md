# Nock Wallet Sige threat model

Pinned spec: `nockchain/lean-wallets` commit `7cc2c62b19461f751b478390b120d4220a51271e`, CAMERA-READY Part II.

Sige is a proposal. This wallet implements the host requirements in Part II §6.1 as far as a browser PWA can, and fail-closes when it cannot.

## Assets

- BIP-39 recovery phrase
- LMS leaf journal (which one-time leaves have signed which bytes)
- SLH-DSA secret seeds
- Cheetah keys for legacy `%pkh` notes

## Browser limits vs spec A7

Spec A7 expects fsync, one process per directory, and no rollback/copy of live LMS state. A PWA cannot match a native directory:

- IndexedDB is not POSIX fsync
- Multiple tabs share one origin
- Site-data clear, profile reset, and storage eviction destroy the journal
- Users can copy a browser profile

Wallet rule: **any journal uncertainty is a restore**. Restore locks LMS for that seed.

## Restore

These events are indistinguishable and all count as restore:

- Import a phrase in this browser
- Clear site data, then re-import
- Import the same phrase in a different browser

The wallet cannot tell them apart and must not try. After IndexedDB is empty it sees a seed and no trusted journal.

Unlocking an existing vault with a passkey is **not** restore. Create (this browser generated the phrase and wrote origin=`created`) is **not** restore.

On restore:

1. Lock LMS for the imported seed before any PQ spend
2. Recover `%2` notes with SLH-DSA
3. Issue a new phrase, require backup, sweep to the new seed
4. Never resume LMS on the restored seed

Coins live on chain. Clearing browser data does not burn funds if the phrase was backed up.

## What this wallet will not do

- Store LMS counters on a server or in cloud sync
- Resume LMS by scanning the chain (spec rule C)
- Advertise a PQ receive address on mainnet before `H_act` and consensus encoding exist
- Broadcast `%2` spends to mainnet RPC while the activation flag is off

## LMS signing discipline

Persist-before-release:

1. Reserve `(q, msg)` durably
2. Sign with deterministic `C_q`
3. Self-verify, including `σ.q = q`
4. Persist `σ`
5. Release `σ`

Retry of the same bytes returns the stored signature. After a crash, only the recorded `(q, msg)` may be re-signed.

Cross-tab signing takes an exclusive Web Lock.

Usable LMS signatures stop at 1000 (H10) or 30 (H5) per account, leaving unused buffer leaves. After that budget, new PQ spends on that account use SLH-DSA. The wallet does not rotate the seed. The UI warns that fees are about 3× higher and that the user should add a new account from the same seed and send the funds there. Restore still issues a new phrase, because LMS state on an imported seed cannot be trusted.

## Dual stack

Legacy Cheetah `%pkh` notes remain spendable with Schnorr until swept. Swaps stay on Cheetah HTLCs until a PQ HTLC layout is specified. Off-chain `nock_signMessage` stays Cheetah; spend tags are not reused for login.

## Residual risk

- This wallet is not audited
- `@noble/post-quantum` is unaudited and not constant-time
- LMS safety depends on this browser profile’s storage surviving
- Spec consensus encoding is still pending; local `%2` construction is gated
