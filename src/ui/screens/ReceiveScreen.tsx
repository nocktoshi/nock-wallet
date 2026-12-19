import { useNavigate } from "react-router-dom";
import { useSession } from "../session.js";
import { Qr } from "../components/Qr.js";
import { CopyButton, Screen } from "../components/primitives.js";
import { PQ_RECIPIENT_PREFIX, sigeSpendEnabled } from "../../nock/sige.js";

export function ReceiveScreen() {
  const { active } = useSession();
  const navigate = useNavigate();
  if (!active) return null;

  const pqOn = sigeSpendEnabled() && Boolean(active.lockRoot);
  const receiveValue = pqOn
    ? `${PQ_RECIPIENT_PREFIX}${active.lockRoot}`
    : active.pkh;

  return (
    <Screen
      title="Receive NOCK"
      subtitle={`To ${active.name}`}
      footer={<button onClick={() => navigate("/")}>← Back</button>}
    >
      <div className="receive">
        <Qr value={receiveValue} size={220} />
        <div className="address-box mono-wrap">{receiveValue}</div>
        <CopyButton text={receiveValue} label="Copy address" />
        {pqOn ? (
          <p className="muted">
            Sige receive uses this wallet&apos;s `%2` lock root. The `pq:` prefix is
            provisional until consensus names a public address format. First-name:{" "}
            {active.firstName}
          </p>
        ) : (
          <p className="muted">
            Cheetah address. Post-quantum receive stays hidden until Sige activation
            (`H_act`, noun layout, and RPC support).
          </p>
        )}
        {active.lmsLocked && (
          <p className="muted">
            LMS is locked for this seed. Recovery spends use SLH-DSA and should
            rotate to a new phrase.
          </p>
        )}
      </div>
    </Screen>
  );
}
