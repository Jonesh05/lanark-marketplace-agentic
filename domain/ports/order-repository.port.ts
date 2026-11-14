import type { Order, OrderStatus, FulfillmentStatus } from "@/lib/types"
import type { Address } from "viem"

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
  findById(orderId: string): Promise<Order | null>
  findByOrderRef?(orderRef: string): Promise<Order | null>
  findActiveByShopkeeper?(shopkeeperId: string): Promise<Order[]>
  findActiveByClient?(clientId: string): Promise<Order[]>
  save(order: Order): Promise<void>
  createOrder?(params: CreateOrderParams): Promise<Order>
  updateStatus(
    orderId: string,
    status: OrderStatus,
    metadata?: {
      txHash?: string
      depositTxHash?: string
      releaseTxHash?: string
      escrowAddress?: Address | string
      [key: string]: unknown
    },
  ): Promise<void>
  updateFulfillmentStatus?(
    orderId: string,
    fulfillmentStatus: FulfillmentStatus,
    actorId: string,
  ): Promise<void>
}
