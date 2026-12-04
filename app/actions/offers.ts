"use server"

type OffersDisabled = {
  ok: false
  error: "offers_disabled"
}

/** @deprecated Buyer-initiated offers are disabled, including legacy requests. */
export async function placeOffer(formData: FormData): Promise<OffersDisabled> {
  void formData
  return { ok: false, error: "offers_disabled" }
}

/** @deprecated Historical offers and their orders are retained, never promoted here. */
export async function decideOffer(
  offerId: string,
  decision: "accepted" | "rejected",
): Promise<OffersDisabled> {
  void offerId
  void decision
  return { ok: false, error: "offers_disabled" }
}
