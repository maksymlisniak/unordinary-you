import { portraitStyles } from "../../shared/portrait";

export type StyleDefinition = {
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
};

/** Public catalog: never put server-only generation prompts here. Retired styles are deactivated by the seed. */
export const PUBLIC_STYLE_CATALOG: ReadonlyArray<StyleDefinition> =
  portraitStyles.map(({ slug, name, description }, index) => ({ slug, name, description, sortOrder: index + 1, isActive: true }));
