import { useCallback, useState } from "react";
import { PortraitWorkspace } from "./PortraitFlow";
export default function TmpHarness() {
  const [signed, setSigned] = useState(!new URLSearchParams(location.hash.slice(1)).has("out"));
  const getToken = useCallback(async () => "t", []);
  return <PortraitWorkspace getToken={getToken} userId={signed ? "user" : null} isSignedIn={signed} account={<button aria-label="Account" style={{ width: 28, height: 28, borderRadius: 99, background: "#57462f" }} />}
    requestSignIn={(prepare, label) => <button className="scene-go" onClick={async () => { await prepare(); setSigned(true); }}>{label}</button>} />;
}
