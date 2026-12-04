import type { EvmAddress, HexString } from "@/domain/value-objects/chain-primitives"

export enum EscrowOnChainState {
  Created = 0,
  Funded = 1,
  Released = 2,
  Refunded = 3,
  Disputed = 4,
  Resolved = 5,
}

export interface EscrowDeploymentResult {
  escrowAddress: EvmAddress
  txHash: HexString | null
  orderRef?: HexString
  isExisting?: boolean
}

export interface EscrowPort {
  createEscrow(
    orderId: string,
    buyer: EvmAddress,
    seller: EvmAddress,
    amountWei: bigint,
  ): Promise<{ escrowAddress: EvmAddress; txHash: EvmAddress | HexString }>
  readEscrowState(escrowAddress: EvmAddress): Promise<{
    state: number | EscrowOnChainState
    amountWei: bigint
    buyer: EvmAddress
    seller: EvmAddress
    balanceWei?: bigint
    token?: EvmAddress
  }>
  releaseEscrow(escrowAddress: EvmAddress): Promise<{ txHash: EvmAddress | HexString }>
  predictEscrowAddress?(orderId: string): Promise<EvmAddress>
}
