import type { ReactNode } from "react";
import { LayoutGrid, Sparkles } from "lucide-react";
import type { Balance } from "../lib/useCredits";

/**
 * Studio header on every flow page: logo · credit counter · My creations (signed in) · account or sign-in slot with a loading skeleton.
 * Everything is plain text and icons. On a phone credits show only their number and My creations only its icon, so the header stays on one line;
 * screen readers still get the full text, and reserved credits are always left to them and the tooltip.
 * `current="library"` marks My creations as the current page. While auth or the balance loads, sized skeletons hold their places
 * (one "Loading account" status for screen readers); once known signed out they disappear.
 */
export function SiteHeader({ balance, isSignedIn, authLoading, account, signIn, current, children }: {
  balance?: Pick<Balance, "available" | "allowance" | "reserved"> | null; isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode; signIn?: ReactNode; current?: "library"; children?: ReactNode;
}) {
  return <header className="story-site-header">
    <a className="font-display-zine" href="/">Unordinary You</a>
    <nav className="story-header-actions" aria-label="Account">
      {(authLoading || (isSignedIn && balance === undefined)) && <span className="story-skeleton story-credit-skeleton" aria-hidden="true" />}
      {isSignedIn && !authLoading && balance && <span className="story-credit-count" title={`${balance.available} of ${balance.allowance} credits available${balance.reserved ? `, ${balance.reserved} reserved` : ""}`}>
        <Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />
        <span className="story-credit-short" aria-hidden="true">{balance.available}</span>
        <span className="story-credit-full">{balance.available} {balance.available === 1 ? "credit" : "credits"}{balance.reserved > 0 && <span className="sr-only">, {balance.reserved} reserved</span>}</span>
      </span>}
      {children}
      {authLoading && <span className="story-skeleton story-library-skeleton" aria-hidden="true" />}
      {isSignedIn && !authLoading && <a className="story-header-library" href="/library" title="My creations" aria-current={current === "library" ? "page" : undefined}>
        <LayoutGrid size={21} strokeWidth={1.75} aria-hidden="true" /><span>My creations</span></a>}
      {authLoading ? <span className="story-account-skeleton" role="status" aria-label="Loading account" /> : isSignedIn ? <span className="story-header-account">{account}</span> : signIn}
    </nav>
  </header>;
}
