import { portraitStyles } from "../../shared/portrait";
import { flowHref } from "../lib/flowState";
import { LandingCard } from "./LandingCard";

/** Landing section where the portrait style is chosen; each card opens the portrait flow at the Photo step. */
export function PortraitTeaser() {
  return <section id="portrait" className="portrait-teaser" aria-labelledby="portrait-teaser-title">
    <div className="portrait-teaser-copy">
      <h2 id="portrait-teaser-title">Or turn your photo into a portrait</h2>
      <p>Upload a photo of yourself and choose one of three hand-made looks.</p>
    </div>
    <ul className="landing-cards">
      {portraitStyles.map(style => <li key={style.slug}><LandingCard title={style.name} detail={style.detail} label={`Create a ${style.name} portrait`}
        href={flowHref("portrait", { selection: style.slug, step: "photo" })}
        picture={<img src={style.image} alt="" loading="lazy" style={{ objectPosition: "50% 10%" }} />} /></li>)}
    </ul>
  </section>;
}
