import { useId, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

type Props = {
  title: string;
  detail: string;
  /** Fills the picture area: an `<img alt="">`, positioned with `style={{ objectPosition }}`. */
  picture: ReactNode;
  /** Accessible name when the visible title is not enough; the detail then becomes the description. */
  label?: string;
} & ({ href: string; onSelect?: never } | { onSelect: () => void; href?: never });

/** One choice on the landing page: picture, title, one-line detail and arrow. A link with `href`, a button with `onSelect`. */
export function LandingCard({ title, detail, picture, label, href, onSelect }: Props) {
  const detailId = useId();
  const content = <>
    <span className="landing-card-picture">{picture}</span>
    <span className="landing-card-copy">
      <strong>{title}</strong>
      <span id={detailId} className="landing-card-detail">{detail}</span>
      <span className="landing-card-arrow"><ArrowRight size={20} aria-hidden="true" /></span>
    </span>
  </>;
  const shared = { className: "landing-card", "aria-label": label, "aria-describedby": label ? detailId : undefined };
  return href !== undefined ? <a {...shared} href={href}>{content}</a> : <button {...shared} type="button" onClick={onSelect}>{content}</button>;
}
