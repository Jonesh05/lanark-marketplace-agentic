export const PSE_GATEWAY_IVA_RATE = 0.19
export const PSE_GATEWAY_PERCENT_RATE = 0.0299
export const PSE_GATEWAY_FIXED_FEE_COP = 900

export const PSE_GATEWAY_EFFECTIVE_PERCENT =
  PSE_GATEWAY_PERCENT_RATE * (1 + PSE_GATEWAY_IVA_RATE)

export const PSE_GATEWAY_EFFECTIVE_FIXED_COP =
  PSE_GATEWAY_FIXED_FEE_COP * (1 + PSE_GATEWAY_IVA_RATE)

export interface PseGatewayFeeBreakdown {
  netOrderCop: number
  gatewayFeeCop: number
  grossTotalCop: number
}

/**
 * Computes the exact gross COP amount to charge at the PSE gateway (ePayco / Davipay)
 * so that after the standard 2.99% + $900 COP + 19% IVA gateway fee, the net settled
 * order value matches `netOrderCop` in integer Colombian pesos.
 */
export function calculatePseGatewayFee(
  netOrderCop: number,
): PseGatewayFeeBreakdown {
  if (!Number.isFinite(netOrderCop) || netOrderCop <= 0) {
    return {
      netOrderCop: 0,
      gatewayFeeCop: 0,
      grossTotalCop: 0,
    }
  }

  const normalizedNet = Math.round(netOrderCop)
  const grossTotalCop = Math.round(
    (normalizedNet + PSE_GATEWAY_EFFECTIVE_FIXED_COP) /
      (1 - PSE_GATEWAY_EFFECTIVE_PERCENT),
  )
  const gatewayFeeCop = grossTotalCop - normalizedNet

  return {
    netOrderCop: normalizedNet,
    gatewayFeeCop,
    grossTotalCop,
  }
}

/**
 * Validates that an ePayco webhook `x_amount` matches the expected gross PSE charge
 * for a given net order COP value (allowing a small integer rounding tolerance).
 */
export function verifyPseGatewayGrossAmount(
  netOrderCop: number,
  receivedGrossCop: number,
  toleranceCop = 2,
): boolean {
  if (
    !Number.isFinite(netOrderCop) ||
    netOrderCop <= 0 ||
    !Number.isFinite(receivedGrossCop) ||
    receivedGrossCop <= 0
  ) {
    return false
  }
  const { grossTotalCop } = calculatePseGatewayFee(netOrderCop)
  return Math.abs(Math.round(receivedGrossCop) - grossTotalCop) <= toleranceCop
}
