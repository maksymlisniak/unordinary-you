import type { ReactNode } from "react";

/**
 * Header of a creation scene: no bar, only the logo, a progress trail on the picture, and the account at its end.
 * The current step is a named pill; the others are dots, and on a phone their count stands in the pill instead.
 * `onStep` makes earlier steps tappable where going back is safe; `disabled` holds them while something is being sent.
 * The account's place is kept while sign-in loads, so nothing moves when `account` or `signIn` comes.
 */
export function SceneHeader({ label, steps, current, onStep, disabled, isSignedIn, authLoading, account, signIn }: {
  label: string; steps: readonly string[]; current: number; onStep?: (step: number) => void; disabled?: boolean;
  isSignedIn?: boolean; authLoading?: boolean; account?: ReactNode; signIn?: ReactNode;
}) {
  return <header className="scene-header">
    <a className="scene-logo font-display-zine" href="/">Unordinary You</a>
    <ol className="scene-trail" aria-label={label}>
      {steps.map((step, index) => <li key={step} aria-current={index === current ? "step" : undefined} data-done={index < current || undefined}>
        {onStep && index < current ? <button type="button" title={step} disabled={disabled} onClick={() => onStep(index)} aria-label={`Back to ${step}`}><i /></button>
          : index === current ? <span data-count={`${index + 1}/${steps.length}`}>{step}</span> : <><i aria-hidden="true" /><span className="sr-only">{step}</span></>}
      </li>)}
    </ol>
    {authLoading ? <span className="scene-account" role="status" aria-label="Loading account"><i /></span>
      : isSignedIn ? account && <span className="scene-account">{account}</span> : signIn && <span className="scene-signin">{signIn}</span>}
  </header>;
}
