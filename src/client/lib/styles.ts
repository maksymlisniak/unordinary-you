export type StyleExample = { before: string; after: string; subject?: "woman" | "man" };

export type PublicStyle = {
  id: number;
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  imageUrl?: string;
  examples?: StyleExample[];
};

export function toPublicStyle(raw: Record<string, unknown>): PublicStyle {
  return {
    id: Number(raw.id),
    slug: String(raw.slug),
    name: String(raw.name),
    description: String(raw.description),
    sortOrder: Number(raw.sortOrder ?? 0),
    isActive: Boolean(raw.isActive ?? true),
    examples: Array.isArray(raw.examples) ? raw.examples.filter((example): example is StyleExample => {
      if (!example || typeof example !== "object") return false;
      const pair = example as Record<string, unknown>;
      return typeof pair.before === "string" && typeof pair.after === "string" &&
        (pair.subject === undefined || pair.subject === "woman" || pair.subject === "man") &&
        /^\/images\/optimized\/[a-z0-9-]+\.webp$/.test(pair.before) &&
        /^\/images\/optimized\/[a-z0-9-]+\.webp$/.test(pair.after);
    }) : [],
    ...(typeof raw.imageUrl === "string" ? { imageUrl: raw.imageUrl } : {}),
  };
}
