import { ClerkProvider, Show, SignInButton, UserButton } from "@clerk/react";

type AuthActionProps = {
  buttonClassName: string;
  label?: string;
};

/**
 * Renders Clerk Sign-In / UserButton when PUBLIC_CLERK_PUBLISHABLE_KEY is
 * configured; renders nothing when running without Clerk keys in starter mode.
 */
export function AuthAction({
  buttonClassName,
  label = "Sign in",
}: AuthActionProps) {
  const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey || publishableKey === "pk_test_replace_me") {
    return null;
  }

  return (
    <ClerkProvider publishableKey={publishableKey}>
      <Show when="signed-out">
        <SignInButton mode="modal">
          <button type="button" className={buttonClassName}>
            {label}
          </button>
        </SignInButton>
      </Show>
      <Show when="signed-in">
        <UserButton />
      </Show>
    </ClerkProvider>
  );
}
