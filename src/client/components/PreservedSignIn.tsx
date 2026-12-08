import { useClerk } from "@clerk/react";
import { useState } from "react";

type Props = { prepare: () => Promise<void>; className: string; disabled?: boolean; children: string };

export function PreservedSignIn(props: Props) {
  const clerk = useClerk();
  return <SignInPreparationButton {...props} open={(returnUrl) => clerk.openSignIn({ forceRedirectUrl: returnUrl, signUpForceRedirectUrl: returnUrl })} />;
}

export function SignInPreparationButton({ prepare, open, className, disabled, children }: Props & { open: (returnUrl: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function signIn() {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      await prepare();
      const returnUrl = `${window.location.origin}${window.location.pathname}${window.location.search}`;
      open(returnUrl);
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <><button type="button" className={className} disabled={disabled || busy} onClick={signIn}>{busy ? "Preparing sign-in…" : children}</button>{error && <p role="alert" className="mt-2 text-sm text-[#7a1c24]">We couldn't temporarily save your selection. Please check your browser's storage settings and try again.</p>}</>;
}
