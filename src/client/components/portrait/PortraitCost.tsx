import type { useCreditBalance } from "../../lib/usePortraitGeneration";

const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const credits = (count: number) => `${count} credit${count === 1 ? "" : "s"}`;

/** What a portrait costs and what is left, beside the main button. Always the server's numbers. */
export function PortraitCost({ credits: { balance, failed, refresh } }: { credits: ReturnType<typeof useCreditBalance> }) {
  if (failed) return <p className="scene-cost" role="alert">Credits are unavailable. <button type="button" className="scene-link" onClick={() => void refresh()}>Try again</button></p>;
  if (!balance) return <p className="scene-cost" role="status">Checking credits…</p>;
  const { available, allowance, reserved, costs, resetsAt } = balance;
  const held = reserved > 0 ? ` ${reserved} reserved.` : "";
  const resets = day.format(new Date(resetsAt));
  return available < costs.portrait
    ? <p className="scene-cost" role="status"><strong>Not enough credits.</strong> A portrait uses {credits(costs.portrait)}, you have {available}.{held} Refreshes {resets}.</p>
    : <p className="scene-cost">Uses {credits(costs.portrait)}. You have {available} of {allowance}.{held} Refreshes {resets}.</p>;
}
