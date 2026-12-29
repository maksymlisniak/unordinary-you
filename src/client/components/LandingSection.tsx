import type { ReactNode, Ref } from "react";
import { ArrowRight } from "lucide-react";

/** One landing section: heading, short introduction (what it makes and what you do), an optional link and its list of `LandingCard` items (`<li>`). The first section is the page's `h1`. */
export function LandingSection({ id, level, title, intro, link, headingRef, children }: {
  id: string; level: 1 | 2; title: string; intro: string; link?: { href: string; text: string }; headingRef?: Ref<HTMLHeadingElement>; children: ReactNode;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return <section id={id} className="landing-section" aria-labelledby={`${id}-title`}>
    <Heading id={`${id}-title`} className="landing-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}<span>.</span></Heading>
    <p className="landing-intro">{intro}</p>
    {link && <a className="landing-link" href={link.href}>{link.text}<ArrowRight size={18} aria-hidden="true" /></a>}
    <ul className="landing-cards">{children}</ul>
  </section>;
}
