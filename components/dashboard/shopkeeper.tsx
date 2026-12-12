import type { Product, Order, OrderItem, Profile, Store } from "@/lib/types"
import type { SellerMetrics } from "@/lib/metrics/seller"
import {
  buildRollupsFromOrders,
  type SalesPeriodRollups,
} from "@/lib/metrics/daily-store-metrics"
import { USDMWeiToHuman } from "@/lib/celo"
import { formatCopm, safeWei } from "@/lib/currency"
import { productUSDM, COP_PER_USD } from "@/lib/pricing"
import type {
  BiProductMargin,
  BiStockVelocityItem,
  BiSettlementFunnel,
} from "@/components/dashboard/bi-copilot"
import {
  ShopkeeperWorkspace,
  type ShopkeeperOfferWithProduct,
} from "@/components/dashboard/shopkeeper-workspace"

export type { ShopkeeperOfferWithProduct }

const LOW_STOCK_UNITS = 5
const RUNWAY_HIGH_DAYS = 7
const RUNWAY_MEDIUM_DAYS = 14

const URGENCY_RANK: Record<BiStockVelocityItem["reorderUrgency"], number> = {
  critical_out_of_stock: 0,
  high: 1,
  medium: 2,
  low: 3,
}

// Urgency reads only real data. A product with paid sales in the last 30 days
// is ranked by the days its stock lasts at that pace; one without sales has no
// pace, so only its units on hand can flag it.
function stockUrgency(
  stock: number,
  daysLeft: number | null,
): BiStockVelocityItem["reorderUrgency"] {
  if (stock === 0) return "critical_out_of_stock"
  if (daysLeft === null) return stock <= LOW_STOCK_UNITS ? "medium" : "low"
  if (daysLeft <= RUNWAY_HIGH_DAYS) return "high"
  if (daysLeft <= RUNWAY_MEDIUM_DAYS) return "medium"
  return "low"
}

export function ShopkeeperDashboard({
  profile,
  store,
  products,
  offers,
  orders,
  orderItems,
  metrics,
  salesRollups,
  justOnboarded,
}: {
  profile: Profile | null
  store: Store | null
  products: Product[]
  offers: ShopkeeperOfferWithProduct[]
  orders: Order[]
  orderItems: OrderItem[]
  metrics: SellerMetrics
  salesRollups?: SalesPeriodRollups
  justOnboarded?: boolean
}) {
  // Enforce tenant isolation: only the shopkeeper's own storefront catalog (my_store_products)
  const ownProducts = profile?.id
    ? products.filter((p) => !p.shopkeeper_id || p.shopkeeper_id === profile.id)
    : products
  const ownProductIds = new Set(ownProducts.map((p) => p.id))

  // Selling price only. No purchase cost is stored anywhere, so cost, profit,
  // margin and price suggestions cannot be computed and stay null.
  const biProducts: BiProductMargin[] = ownProducts.map((p) => {
    const priceUsdm = Number(productUSDM(p.price_cents, p.currency, p.price_USDM).toFixed(2))
    const priceCop =
      p.currency === "COP"
        ? Math.round(p.price_cents / 100)
        : Math.round(priceUsdm * COP_PER_USD)

    return {
      id: p.id,
      title: p.title,
      priceUsdm,
      priceCop,
      costUSDM: null,
      grossProfit: null,
      grossMarginPct: null,
      isHealthy: null,
      suggestedPriceUSDM: null,
    }
  })

  // Stock pace comes from metrics.stockRunway only (paid orders, last 30 days).
  const biVelocity: BiStockVelocityItem[] = (metrics.stockRunway ?? [])
    .filter((r) => ownProductIds.has(r.id))
    .map((r) => ({
      id: r.id,
      title: r.title,
      currentStock: r.stock,
      dailyRunRate: r.dailyRate,
      runoutDays: r.daysLeft,
      unitsSold30d: r.unitsSold30d,
      reorderUrgency: stockUrgency(r.stock, r.daysLeft),
    }))
    .sort((a, b) => URGENCY_RANK[a.reorderUrgency] - URGENCY_RANK[b.reorderUrgency])

  // Every order lands in exactly one group, so the groups add up to orders.length.
  let awaitingCount = 0
  let escrowedCount = 0
  let settledCount = 0
  let disputedCount = 0
  let notAuthorizedCount = 0
  let closedCount = 0
  let unclassifiedCount = 0
  let escrowedWei = BigInt(0)

  for (const o of orders) {
    switch (o.status) {
      case "pending":
      case "submitted":
      case "awaiting_settlement":
        awaitingCount += 1
        break
      case "escrowed":
      case "confirmed":
        escrowedCount += 1
        escrowedWei += safeWei(o.total_USDM_wei ?? o.amount_USDM_wei)
        break
      case "settled":
        settledCount += 1
        break
      case "disputed":
        disputedCount += 1
        break
      case "preinscribed":
        notAuthorizedCount += 1
        break
      case "cancelled":
      case "failed":
        closedCount += 1
        break
      default:
        unclassifiedCount += 1
    }
  }

  const biFunnel: BiSettlementFunnel = {
    awaitingCount,
    escrowedCount,
    settledCount,
    disputedCount,
    notAuthorizedCount,
    closedCount,
    unclassifiedCount,
    escrowedUsdm: Number(USDMWeiToHuman(escrowedWei)) || 0,
    escrowedCopm: formatCopm(escrowedWei),
  }

  const normalizedStore: Store | null = store
    ? {
        ...store,
        business_rubro: store.business_rubro ?? store.business_category ?? null,
        internal_tax_code: store.internal_tax_code ?? store.ciiu_code ?? null,
      }
    : null

  return (
    <ShopkeeperWorkspace
      profile={profile}
      store={normalizedStore}
      products={ownProducts}
      offers={offers}
      orders={orders}
      orderItems={orderItems}
      metrics={metrics}
      salesRollups={salesRollups ?? buildRollupsFromOrders(orders)}
      biProducts={biProducts}
      biVelocity={biVelocity}
      biFunnel={biFunnel}
      justOnboarded={justOnboarded}
    />
  )
}
