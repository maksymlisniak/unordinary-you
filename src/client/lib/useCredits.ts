import { useEffect, useState } from "react";

type GenerationCosts = { portrait: number; comicBook: number; childrensBook: number; motionStory: number };
export type Balance = { available: number; allowance: number; reserved: number; resetsAt: number; costs: GenerationCosts };

export async function readCreditBalance(response: Response): Promise<Balance> {
  if (!response.ok) throw new Error("credits_unavailable");
  const balance = await response.json() as Balance | null;
  if (!balance || ![balance.available, balance.allowance, balance.reserved, balance.resetsAt].every(Number.isFinite)
    || ![balance.costs?.portrait, balance.costs?.comicBook, balance.costs?.childrensBook, balance.costs?.motionStory]
      .every(value => typeof value === "number" && Number.isSafeInteger(value) && value > 0)) {
    throw new Error("invalid_credits");
  }
  return balance;
}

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
        const value = await readCreditBalance(response);
        if (!controller.signal.aborted) setBalance(value);
      } catch { if (!controller.signal.aborted) setBalance(null); }
    })();
    return () => controller.abort();
  }, [getToken, enabled, refresh]);
  return balance;
}
