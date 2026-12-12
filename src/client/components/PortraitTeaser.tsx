import { portraitStyles } from "../../shared/portrait";
import { flowHref } from "../lib/flowState";
import { Easel } from "./Easel";

/** Landing section where the portrait style is chosen; each easel opens the portrait flow at the Photo step. */
export function PortraitTeaser() {
  return <section id="portrait" className="portrait-teaser" aria-labelledby="portrait-teaser-title">
    <div className="portrait-teaser-copy">
      <h2 id="portrait-teaser-title">Or turn your photo into a portrait</h2>
      <p>Upload a photo of yourself and choose one of three hand-made looks.</p>
    </div>
    <ul className="portrait-easels">
      {portraitStyles.map(style => <li key={style.slug}><a href={flowHref("portrait", { selection: style.slug, step: "photo" })} aria-label={`Create a ${style.name} portrait`}><Easel image={style.image} name={style.name} /></a></li>)}
    </ul>
  </section>;
}
