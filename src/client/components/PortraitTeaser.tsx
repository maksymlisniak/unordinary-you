import { portraitStyles } from "../../shared/portrait";
import { flowHref } from "../lib/flowState";
import { LandingCard } from "./LandingCard";
import { LandingSection } from "./LandingSection";

/** Landing section where the portrait style is chosen; each card opens the portrait flow at the Photo step. */
export function PortraitTeaser() {
  return <LandingSection id="portrait" level={2} title="Create your portrait" intro="Turn a photo of yourself into an illustrated portrait in pen and marker, cut paper or crayon. Choose a style, add your photo and download the finished picture.">
    {portraitStyles.map(style => <li key={style.slug}><LandingCard title={style.name} detail={style.detail} label={`Create a ${style.name} portrait`}
      href={flowHref("portrait", { selection: style.slug, step: "photo" })}
      picture={<img src={style.image} alt="" loading="lazy" style={{ objectPosition: "50% 10%" }} />} /></li>)}
  </LandingSection>;
}
