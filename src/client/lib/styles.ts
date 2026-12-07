export type PublicStyle = {
  id: number;
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  imageUrl?: string;
};

export function toPublicStyle(raw: Record<string, unknown>): PublicStyle {
  return {
    id: Number(raw.id),
    slug: String(raw.slug),
    name: String(raw.name),
    description: String(raw.description),
    sortOrder: Number(raw.sortOrder ?? 0),
    isActive: Boolean(raw.isActive ?? true),
    ...(typeof raw.imageUrl === "string" ? { imageUrl: raw.imageUrl } : {}),
  };
}
