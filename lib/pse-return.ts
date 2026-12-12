export interface PseReturnContext {
  /** True for both the checkout entry and the provider return. */
  isPseFlow: boolean
  /** True only when the buyer is coming back from the PSE provider. */
  isPseReturn: boolean
  orderId: string | null
  sandboxOutcome: "approved" | "failed" | null
}

type SearchParamsLike = {
  get(name: string): string | null
}

/**
 * Canonical dashboard URL used by every PSE provider after the hosted payment.
 * Keeping the method in the URL prevents the dashboard from treating the
 * return as a new on-chain payment request.
 */
export function buildPseReturnUrl(origin: string, orderId: string): string {
  const url = new URL("/dashboard", origin)
  url.searchParams.set("pay", orderId)
  url.searchParams.set("method", "pse")
  url.searchParams.set("pse", "returned")
  return url.toString()
}

/**
 * Reads both the current return contract and the legacy return contract
 * (`pay + pse=returned`) so payments started before a deploy remain safe.
 */
export function readPseReturn(params: SearchParamsLike): PseReturnContext {
  const orderId = params.get("pay")?.trim() || null
  const isPseReturn = params.get("pse") === "returned"
  const isPseFlow = isPseReturn || params.get("method") === "pse"
  const rawOutcome = params.get("sandbox_result")
  const sandboxOutcome =
    rawOutcome === "approved" || rawOutcome === "failed" ? rawOutcome : null

  return { isPseFlow, isPseReturn, orderId, sandboxOutcome }
}
