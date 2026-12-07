import { useEffect, useState } from "react";
import type { PublicStyle, StyleExample } from "./styles";

/** Select once per style for this view; always keep the before/after pair together. */
export function useStyleExamples(styles: ReadonlyArray<PublicStyle>) {
  const [chosen, setChosen] = useState<Record<string, StyleExample>>({});
  useEffect(() => {
    setChosen((previous) => {
      const next: Record<string, StyleExample> = {};
      for (const style of styles) {
        const examples = style.examples ?? [];
        const previousPair = previous[style.slug];
        if (previousPair && examples.some((pair) => pair.before === previousPair.before && pair.after === previousPair.after)) next[style.slug] = previousPair;
        else if (examples.length) next[style.slug] = examples[Math.floor(Math.random() * examples.length)];
      }
      return next;
    });
  }, [styles]);
  return (style: PublicStyle) => chosen[style.slug] ?? style.examples?.[0];
}
