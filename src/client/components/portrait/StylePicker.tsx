import { portraitStyles, type PortraitStyleSlug } from "../../../shared/portrait";

const shortNames: Partial<Record<PortraitStyleSlug, string>> = { "paper-cut-collage": "Paper Cut" };

/** The three styles as picture cards. Native radio buttons, so arrow keys, focus and announcements come from the browser. */
export function StylePicker({ value, onPick }: { value: PortraitStyleSlug; onPick: (slug: PortraitStyleSlug) => void }) {
  return <fieldset className="scene-styles">
    <legend className="sr-only">Portrait style</legend>
    {portraitStyles.map(style => <label key={style.slug}>
      <input type="radio" name="portrait-style" className="sr-only" value={style.slug} checked={style.slug === value} onChange={() => onPick(style.slug)} aria-label={style.name} />
      <img src={style.image} alt="" draggable={false} />
      <span>{shortNames[style.slug] ?? style.name}</span>
    </label>)}
  </fieldset>;
}
