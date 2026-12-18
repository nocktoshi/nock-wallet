import { describe, expect, it } from "vitest";
import {
  TxBuilder,
  deriveMasterKeyFromMnemonic,
  hashPublicKey,
  hashU64,
  lockFromList,
  pkhSingle,
  rawTxFromProtobuf,
  rawTxToProtobuf,
  rawTxV1ToNockchainTx,
  nockchainTxToRawTx,
  spendConditionNewPkh,
  txEngineSettingsV1BythosDefault,
} from "@nockchain/rose-ts";
import { summarizeTx } from "./tx-summary.js";

const NICKS = 65536n;
const PAYMENT = "8s29XUK8Do7QWt2MHfPdd1gDSta6db4c3bQrxP1YdJNfXpL3WPzTT5";
const GIFT = 500n * NICKS;

const payer = hashPublicKey(
  deriveMasterKeyFromMnemonic(
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    ""
  ).publicKey
);

function note(nock: bigint) {
  return {
    version: 1 as const,
    origin_page: 0,
    name: { first: hashU64(1n), last: hashU64(2n) },
    note_data: [],
    assets: String(nock * NICKS),
  };
}

function paymentTx(who: string) {
  const input = note(20000n);
  const lock = {
    lock: lockFromList([spendConditionNewPkh(pkhSingle(who))]),
    lock_sp_index: 0,
  };
  const builder = new TxBuilder(txEngineSettingsV1BythosDefault());
  builder.simpleSpend([input], [lock], PAYMENT, String(GIFT) as never, null, who, false);
  const tx = builder.build();
  return rawTxV1ToNockchainTx(rawTxFromProtobuf(rawTxToProtobuf(nockchainTxToRawTx(tx))));
}

describe("summarizeTx", () => {
  it("counts a 500 NOCK treasury payment as leaving and the rest as change", () => {
    const summary = summarizeTx(paymentTx(payer));
    expect(summary.decoded).toBe(true);
    expect(summary.changeOnly).toBe(false);
    const payment = summary.outputs.find((line) => line.label === "Payment");
    const change = summary.outputs.find((line) => line.label === "Change");
    expect(payment?.amountNicks).toBe(GIFT);
    expect(change?.amountNicks).toBeGreaterThan(0n);
    expect(summary.leavingNicks).toBe(GIFT + (summary.feeNicks ?? 0n));
    expect(summary.feeNicks! > 3n * NICKS && summary.feeNicks! < 4n * NICKS).toBe(true);
  });

  it("treats a payment back to the spent address as change, so only the fee leaves", () => {
    const summary = summarizeTx(paymentTx(PAYMENT));
    expect(summary.changeOnly).toBe(true);
    expect(summary.outputs).toHaveLength(1);
    expect(summary.outputs[0]?.label).toBe("Change");
    expect(summary.leavingNicks).toBe(summary.feeNicks);
    expect(summary.feeNicks! > 3n * NICKS && summary.feeNicks! < 4n * NICKS).toBe(true);
  });
});
