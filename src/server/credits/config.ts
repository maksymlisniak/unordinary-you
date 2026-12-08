export const DEFAULT_MONTHLY_CREDITS = 5;

/** Validate configuration before granting or reserving credits; malformed values fail closed. */
export function monthlyCreditAllowance(value?: string): number {
  if (value === undefined) return DEFAULT_MONTHLY_CREDITS;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new Error("invalid_monthly_credits");
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new Error("invalid_monthly_credits");
  return amount;
}
