import type { EvmAddress } from "@/domain/value-objects/chain-primitives"

export type DomainOrderStatus =
  | "preinscribed"
  | "pending"
  | "awaiting_settlement"
  | "confirmed"
  | "escrowed"
  | "settled"
  | "paid"
  | "disputed"
  | "refunded"
  | "cancelled"
  | "canceled"
  | "failed"
  | string

export type DomainFulfillmentStatus =
  | "pending_review"
  | "accepted"
  | "preparing"
  | "ready_for_pickup"
  | "dispatched"
  | "shipped"
  | "delivered"
  | "cancelled"
  | string

export interface DomainOrder {
  id: string
  client_id: string
  shopkeeper_id: string
  status: DomainOrderStatus
  fulfillment_status?: DomainFulfillmentStatus | null
  amount_USDM_wei?: string | null
  total_USDM_wei?: string | null
  escrow_address?: string | null
  purchase_ref?: string | null
}

export interface CreateOrderParams {
  clientId: string
  shopkeeperId: string
  storeId?: string
  source: "direct" | "offer" | "agent"
  amountWei: bigint
  totalWei: bigint
  shippingAddress?: string
  deliveryAddressHash?: string
  deliveryContactHash?: string
  purchaseRef: string
  items: Array<{
    productId: string
    quantity: number
    unitPriceCents: number
    currency: string
    unitPriceWei: bigint
    titleSnapshot: string
  }>
}

export interface OrderRepositoryPort {
  findById(orderId: string): Promise<DomainOrder | null>
  findByOrderRef?(orderRef: string): Promise<DomainOrder | null>
  findActiveByShopkeeper?(shopkeeperId: string): Promise<DomainOrder[]>
  findActiveByClient?(clientId: string): Promise<DomainOrder[]>
  save(order: DomainOrder): Promise<void>
  createOrder?(params: CreateOrderParams): Promise<DomainOrder>
  updateStatus(
    orderId: string,
    status: DomainOrderStatus,
    metadata?: {
      txHash?: string
      depositTxHash?: string
      releaseTxHash?: string
      escrowAddress?: EvmAddress | string
      [key: string]: unknown
    },
  ): Promise<void>
  updateFulfillmentStatus?(
    orderId: string,
    fulfillmentStatus: DomainFulfillmentStatus,
    actorId: string,
  ): Promise<void>
}
