export type PortraitResult =
  | { state: "pending" }
  | { state: "completed"; image: ArrayBuffer; contentType: string };

export interface PortraitProvider {
  submit(input: { prompt: string; image: ArrayBuffer; contentType: string }): Promise<string>;
  result(requestId: string): Promise<PortraitResult>;
}

/** A definite provider rejection, as opposed to an uncertain submission. */
export class ProviderRejectedError extends Error {
  constructor(public readonly status: number) { super("provider_rejected"); }
}
