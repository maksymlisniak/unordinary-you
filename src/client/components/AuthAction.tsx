import { ClerkProvider, Show, SignInButton, UserButton } from "@clerk/react";
import { PreservedSignIn } from "./PreservedSignIn";

type AuthActionProps = {
  buttonClassName: string;
  label?: string;
  insideProvider?: boolean;
  prepareSignIn?: () => Promise<void>;
};

/**
 * Renders Clerk Sign-In / UserButton when PUBLIC_CLERK_PUBLISHABLE_KEY is
 * configured; renders nothing when running without Clerk keys in starter mode.
 */
export function AuthAction({
  buttonClassName,
  label = "Sign in",
  insideProvider = false,
  prepareSignIn,
}: AuthActionProps) {
  const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey || publishableKey === "pk_test_replace_me") {
    return null;
  }

  const content = (
    <>
      <Show when="signed-out">
        {prepareSignIn ? <PreservedSignIn prepare={prepareSignIn} className={buttonClassName}>{label}</PreservedSignIn> : <SignInButton mode="modal">
          <button type="button" className={buttonClassName}>{label}</button>
        </SignInButton>}
      </Show>
      <Show when="signed-in">
        <UserButton />
      </Show>
    </>
  );
  return insideProvider ? content : <ClerkProvider publishableKey={publishableKey}>{content}</ClerkProvider>;
}
