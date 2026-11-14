import type { Address, Hex } from "viem"

export enum EscrowOnChainState {
  Created = 0,
  Funded = 1,
  Released = 2,
  Refunded = 3,
  Disputed = 4,
  Resolved = 5,
}

export interface EscrowDeploymentResult {
  escrowAddress: Address
  txHash: Hex | null
  orderRef?: Hex
  isExisting?: boolean
}

export interface EscrowPort {
  createEscrow(
    orderId: string,
    buyer: Address,
    seller: Address,
    amountWei: bigint,
  ): Promise<{ escrowAddress: Address; txHash: Address | Hex }>;
  readEscrowState(escrowAddress: Address): Promise<{
    state: number | EscrowOnChainState
    amountWei: bigint
    buyer: Address
    seller: Address
    balanceWei?: bigint
    token?: Address
  }>;
  releaseEscrow(escrowAddress: Address): Promise<{ txHash: Address | Hex }>;
  predictEscrowAddress?(orderId: string): Promise<Address>;
}
