import { StoryWorkspace } from "./StoryStudio";
const getToken = async () => "t";
export default function HarnessTmp() {
  const out = new URLSearchParams(location.search).has("out") || sessionStorage.getItem("out");
  if (out) sessionStorage.setItem("out", "1");
  return <StoryWorkspace getToken={getToken} isSignedIn={!out} restoreDraft={false} account={<span />} requestSignIn={(_p, label) => <button type="button" className={label === "Sign in" ? "studio-link" : "studio-primary"}>{label}</button>} />;
}
