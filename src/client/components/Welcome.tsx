import {
  ClerkProvider,
  Show,
  SignInButton,
  UserButton,
  useAuth,
} from "@clerk/react";
import { useState } from "react";

function Authenticated() {
  const { getToken } = useAuth();
  const [result, setResult] = useState("");
  async function checkIdentity() {
    const token = await getToken();
    const response = await fetch("/api/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    setResult(JSON.stringify(await response.json()));
  }
  return (
    <>
      <UserButton />
      <button onClick={checkIdentity}>Check API identity</button>
      <p>{result}</p>
    </>
  );
}

export default function Welcome() {
  const publishableKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  if (!publishableKey)
    return <p>Set PUBLIC_CLERK_PUBLISHABLE_KEY to enable sign-in.</p>;
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <Show when="signed-out">
        <SignInButton />
      </Show>
      <Show when="signed-in">
        <Authenticated />
      </Show>
    </ClerkProvider>
  );
}
