import type { ReactNode } from "react";

/**
 * Header of a creation scene: no bar, only the logo and a progress trail on the picture. The current step is a named pill; the others are dots.
 * `onStep` makes earlier steps tappable where going back is safe; `disabled` holds them while something is being sent. `account` sits at the end of the trail.
 */
export function SceneHeader({ label, steps, current, onStep, disabled, account }: { label: string; steps: readonly string[]; current: number; onStep?: (step: number) => void; disabled?: boolean; account?: ReactNode }) {
  return <header className="scene-header">
    <a className="scene-logo font-display-zine" href="/">Unordinary You</a>
    <ol className="scene-trail" aria-label={label}>
      {steps.map((step, index) => <li key={step} aria-current={index === current ? "step" : undefined} data-done={index < current || undefined}>
        {onStep && index < current ? <button type="button" title={step} disabled={disabled} onClick={() => onStep(index)} aria-label={`Back to ${step}`}><i /></button>
          : index === current ? <span>{step}</span> : <><i aria-hidden="true" /><span className="sr-only">{step}</span></>}
      </li>)}
    </ol>
    {account && <span className="scene-account">{account}</span>}
  </header>;
}
