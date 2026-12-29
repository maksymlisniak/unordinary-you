import type { ReactNode, Ref } from "react";
import { ArrowRight } from "lucide-react";

/** One landing section: heading, short introduction (what it makes and what you do), an optional link and its list of `LandingCard` items (`<li>`). */
export function LandingSection({ id, title, intro, link, headingRef, children }: {
  id: string; title: string; intro: string; link?: { href: string; text: string }; headingRef?: Ref<HTMLHeadingElement>; children: ReactNode;
}) {
  return <section id={id} className="landing-section" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`} className="landing-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}<span>.</span></h2>
    <p className="landing-intro">{intro}</p>
    {link && <a className="landing-link" href={link.href}>{link.text}<ArrowRight size={18} aria-hidden="true" /></a>}
    <ul className="landing-cards">{children}</ul>
  </section>;
}
