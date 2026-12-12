/** Progress for both creation flows: the format or style chosen on the landing page, a link back to change it, and the steps. */
export function FlowProgress({ label, choice, changeHref, changeLabel, steps, current }: { label: string; choice: string; changeHref: string; changeLabel: string; steps: readonly string[]; current: number }) {
  return <div className="studio-toolbar">
    <ol className="studio-steps" aria-label={label}>
      {steps.map((step, index) => <li key={step} aria-current={current === index ? "step" : undefined} data-done={index < current}><span>{step}</span></li>)}
    </ol>
    <p className="studio-choice"><span>{choice}</span><a href={changeHref} aria-label={changeLabel}>Change</a></p>
  </div>;
}
