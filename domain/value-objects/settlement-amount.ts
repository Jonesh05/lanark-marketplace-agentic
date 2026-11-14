/**
 * Pure Domain Value Object: SettlementAmount
 *
 * Represents an authoritative settlement amount in Celo Mainnet USDm (18 decimals).
 * Invariant: Never negative, operates purely on bigint wei to eliminate floating point rounding errors.
 * Protocol fee calculation adheres to LanarkEscrow logic (default 100 bps / 1.00%, capped at 1000 bps / 10.00%).
 */

export class SettlementAmount {
  readonly wei: bigint

  static readonly DECIMALS = 18
  static readonly WEI_PER_UNIT = BigInt("1000000000000000000") // 10^18
  static readonly DEFAULT_FEE_BPS = BigInt(100)
  static readonly MAX_FEE_BPS = BigInt(1000)

  private constructor(wei: bigint) {
    if (wei < BigInt(0)) {
      throw new Error(`Settlement amount cannot be negative: ${wei.toString()}`)
    }
    this.wei = wei
  }

  static fromWei(wei: bigint | string): SettlementAmount {
    const parsed = typeof wei === "string" ? BigInt(wei) : wei
    return new SettlementAmount(parsed)
  }

  static fromUSDM(amount: number | string): SettlementAmount {
    const raw = (typeof amount === "number" ? amount.toFixed(SettlementAmount.DECIMALS) : String(amount)).trim()
    const isNegative = raw.startsWith("-") || (typeof amount === "number" && amount < 0)
    const str = raw.startsWith("-") ? raw.slice(1) : raw
    const parts = str.split(".")
    const whole = parts[0] ? BigInt(parts[0]) : BigInt(0)
    let fractionStr = parts[1] ?? ""
    if (fractionStr.length > SettlementAmount.DECIMALS) {
      fractionStr = fractionStr.slice(0, SettlementAmount.DECIMALS)
    } else {
      fractionStr = fractionStr.padEnd(SettlementAmount.DECIMALS, "0")
    }
    const fraction = BigInt(fractionStr)
    const totalWei = whole * SettlementAmount.WEI_PER_UNIT + fraction
    if (isNegative && totalWei > BigInt(0)) {
      throw new Error(`Settlement amount cannot be negative: ${amount}`)
    }
    return new SettlementAmount(totalWei)
  }

  static fromCents(cents: number): SettlementAmount {
    if (cents < 0) {
      throw new Error(`Cents cannot be negative: ${cents}`)
    }
    // 100 cents = 1 unit = 10^18 wei -> 1 cent = 10^16 wei
    const wei = BigInt(Math.round(cents)) * BigInt("10000000000000000")
    return new SettlementAmount(wei)
  }

  static zero(): SettlementAmount {
    return new SettlementAmount(BigInt(0))
  }

  isZero(): boolean {
    return this.wei === BigInt(0)
  }

  toWei(): bigint {
    return this.wei
  }

  toWeiString(): string {
    return this.wei.toString()
  }

  toUSDMNumber(): number {
    return Number(this.wei) / Number(SettlementAmount.WEI_PER_UNIT)
  }

  toUSDMString(fractionDigits = 4): string {
    const whole = this.wei / SettlementAmount.WEI_PER_UNIT
    const remainder = this.wei % SettlementAmount.WEI_PER_UNIT
    const fraction = remainder.toString().padStart(SettlementAmount.DECIMALS, "0")
    return `${whole.toString()}.${fraction.slice(0, fractionDigits)}`
  }

  calculateFee(feeBps: bigint = SettlementAmount.DEFAULT_FEE_BPS): {
    feeWei: bigint
    sellerNetWei: bigint
  } {
    if (feeBps > SettlementAmount.MAX_FEE_BPS) {
      throw new Error(`Fee bps ${feeBps.toString()} exceeds maximum ${SettlementAmount.MAX_FEE_BPS.toString()}`)
    }
    const feeWei = (this.wei * feeBps) / BigInt(10000)
    const sellerNetWei = this.wei - feeWei
    return { feeWei, sellerNetWei }
  }

  add(other: SettlementAmount): SettlementAmount {
    return new SettlementAmount(this.wei + other.wei)
  }

  subtract(other: SettlementAmount): SettlementAmount {
    if (this.wei < other.wei) {
      throw new Error(`Resulting settlement amount cannot be negative: ${this.wei.toString()} - ${other.wei.toString()}`)
    }
    return new SettlementAmount(this.wei - other.wei)
  }

  multiply(quantity: number | bigint): SettlementAmount {
    const q = typeof quantity === "number" ? BigInt(quantity) : quantity
    if (q < BigInt(0)) {
      throw new Error(`Multiplier cannot be negative: ${q.toString()}`)
    }
    return new SettlementAmount(this.wei * q)
  }
}
