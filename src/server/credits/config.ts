export const DEFAULT_MONTHLY_CREDITS = 10;
export const DEFAULT_GENERATION_CREDIT_COSTS = {
  portrait: 1,
  comicBook: 5,
  childrensBook: 4,
  motionStory: 6,
} as const;

export type GenerationCostEnv = {
  PORTRAIT_CREDITS?: string;
  COMIC_BOOK_CREDITS?: string;
  CHILDRENS_BOOK_CREDITS?: string;
  MOTION_STORY_CREDITS?: string;
};

function configuredCost(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new Error("invalid_generation_credit_cost");
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new Error("invalid_generation_credit_cost");
  return amount;
}

export function generationCostsFromEnv(env: GenerationCostEnv = {}) {
  return {
    portrait: configuredCost(env.PORTRAIT_CREDITS, DEFAULT_GENERATION_CREDIT_COSTS.portrait),
    comicBook: configuredCost(env.COMIC_BOOK_CREDITS, DEFAULT_GENERATION_CREDIT_COSTS.comicBook),
    childrensBook: configuredCost(env.CHILDRENS_BOOK_CREDITS, DEFAULT_GENERATION_CREDIT_COSTS.childrensBook),
    motionStory: configuredCost(env.MOTION_STORY_CREDITS, DEFAULT_GENERATION_CREDIT_COSTS.motionStory),
  };
}

/** Validate configuration before granting or reserving credits; malformed values fail closed. */
export function monthlyCreditAllowance(value?: string): number {
  if (value === undefined) return DEFAULT_MONTHLY_CREDITS;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new Error("invalid_monthly_credits");
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new Error("invalid_monthly_credits");
  return amount;
}
