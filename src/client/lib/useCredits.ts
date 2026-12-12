import { useEffect, useState } from "react";

export type Balance = { available: number; allowance: number; reserved: number; resetsAt: number };

/** Signed-in monthly balance; `undefined` while loading, `null` when unavailable. Refetches when `refresh` changes. */
export function useCredits(getToken: () => Promise<string | null>, enabled: boolean | undefined, refresh: unknown) {
  const [balance, setBalance] = useState<Balance | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const token = await getToken();
        if (!token) throw new Error("not_signed_in");
        const response = await fetch("/api/credits", { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error("credits_unavailable");
        const value = await response.json() as Balance;
        if (![value.available, value.allowance, value.reserved, value.resetsAt].every(Number.isFinite)) throw new Error("invalid_credits");
        if (!controller.signal.aborted) setBalance(value);
      } catch { if (!controller.signal.aborted) setBalance(null); }
    })();
    return () => controller.abort();
  }, [getToken, enabled, refresh]);
  return balance;
}
