import type { ReactNode, Ref } from "react";

/** One landing section: heading, one-line introduction and its list of `LandingCard` items (`<li>`). The first section is the page's `h1`. */
export function LandingSection({ id, level, title, intro, headingRef, children }: {
  id: string; level: 1 | 2; title: string; intro: string; headingRef?: Ref<HTMLHeadingElement>; children: ReactNode;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return <section id={id} className="landing-section" aria-labelledby={`${id}-title`}>
    <Heading id={`${id}-title`} className="landing-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}<span>.</span></Heading>
    <p className="landing-intro">{intro}</p>
    <ul className="landing-cards">{children}</ul>
  </section>;
}
