/**
 * Pure Domain Value Object: NegotiationBand
 *
 * Enforces the LANARK invariant: autonomous agent negotiation floor is 82%
 * and ceiling is 100% of listing price. Prevents predatory discounting below
 * 82% while enabling competitive dynamic bargaining.
 *
 * Operates purely on 18-decimal bigint wei amounts (zero floating-point drift).
 */

export class NegotiationBand {
  readonly listPriceWei: bigint
  readonly floorWei: bigint
  readonly ceilingWei: bigint

  static readonly MIN_PERCENT = BigInt(82)
  static readonly MAX_PERCENT = BigInt(100)

  private constructor(listPriceWei: bigint) {
    if (listPriceWei <= BigInt(0)) {
      throw new Error("List price must be strictly positive to establish negotiation band")
    }
    this.listPriceWei = listPriceWei
    const rawFloor = (listPriceWei * NegotiationBand.MIN_PERCENT) / BigInt(100)
    this.floorWei = rawFloor > BigInt(0) ? rawFloor : BigInt(1)
    this.ceilingWei = listPriceWei
  }

  static fromWei(listPriceWei: bigint | string): NegotiationBand {
    const wei = typeof listPriceWei === "string" ? BigInt(listPriceWei) : listPriceWei
    return new NegotiationBand(wei)
  }

  isWithinBand(offerWei: bigint | string): boolean {
    const wei = typeof offerWei === "string" ? BigInt(offerWei) : offerWei
    if (wei <= BigInt(0)) return false
    return wei >= this.floorWei && wei <= this.ceilingWei
  }

  validate(offerWei: bigint | string): {
    valid: boolean
    floorWei: bigint
    ceilingWei: bigint
    reason?: string
  } {
    const wei = typeof offerWei === "string" ? BigInt(offerWei) : offerWei
    if (wei <= BigInt(0)) {
      return {
        valid: false,
        floorWei: this.floorWei,
        ceilingWei: this.ceilingWei,
        reason: "Offer must be strictly positive",
      }
    }
    if (wei < this.floorWei) {
      return {
        valid: false,
        floorWei: this.floorWei,
        ceilingWei: this.ceilingWei,
        reason: `Offer of ${wei.toString()} wei is below minimum 82% floor (${this.floorWei.toString()} wei)`,
      }
    }
    if (wei > this.ceilingWei) {
      return {
        valid: false,
        floorWei: this.floorWei,
        ceilingWei: this.ceilingWei,
        reason: `Offer of ${wei.toString()} wei exceeds 100% listing price (${this.ceilingWei.toString()} wei)`,
      }
    }
    return {
      valid: true,
      floorWei: this.floorWei,
      ceilingWei: this.ceilingWei,
    }
  }

  calculateOfferRatio(offerWei: bigint | string): number {
    const wei = typeof offerWei === "string" ? BigInt(offerWei) : offerWei
    if (this.listPriceWei === BigInt(0)) return 0
    // Return float representation of ratio (e.g. 0.85 for 85%)
    return Number((wei * BigInt(10000)) / this.listPriceWei) / 10000
  }
}
