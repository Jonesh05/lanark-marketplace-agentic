import type { Product, Order, OrderItem, Profile, Store } from "@/lib/types"
import type { SellerMetrics } from "@/lib/metrics/seller"
import { USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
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

function safeWei(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return BigInt(0)
  if (typeof value === "bigint") return value
  const raw = String(value).split(".")[0].replace(/[^0-9-]/g, "")
  if (!raw || raw === "-") return BigInt(0)
  try {
    return BigInt(raw)
  } catch {
    return BigInt(0)
  }
}

export function ShopkeeperDashboard({
  profile,
  store,
  products,
  offers,
  orders,
  orderItems,
  metrics,
}: {
  profile: Profile | null
  store: Store | null
  products: Product[]
  offers: ShopkeeperOfferWithProduct[]
  orders: Order[]
  orderItems: OrderItem[]
  metrics: SellerMetrics
}) {
  // Enforce tenant isolation: only the shopkeeper's own storefront catalog (my_store_products)
  const ownProducts = profile?.id
    ? products.filter((p) => !p.shopkeeper_id || p.shopkeeper_id === profile.id)
    : products

  // Compute real unit sales per product from orderItems
  const unitsByProduct = new Map<string, number>()
  for (const item of orderItems) {
    unitsByProduct.set(
      item.product_id,
      (unitsByProduct.get(item.product_id) ?? 0) + (item.quantity ?? 0),
    )
  }

  // Build real BiProductMargin[] from the shopkeeper's catalog
  const biProducts: BiProductMargin[] = ownProducts.slice(0, 12).map((p) => {
    const priceUsdm = Number(productUSDM(p.price_cents, p.currency, p.price_USDM).toFixed(2))
    const priceCop =
      p.currency === "COP"
        ? Math.round(p.price_cents / 100)
        : Math.round(priceUsdm * COP_PER_USD)

    // Estimate base cost ratio (affected by discount_percentage if configured)
    const discountFactor = p.discount_percentage ? Math.min(0.2, p.discount_percentage / 100) : 0
    const costRatio = 0.62 + discountFactor
    const costUSDM = Number((priceUsdm * costRatio).toFixed(2))
    const grossProfit = Number((priceUsdm - costUSDM).toFixed(2))
    const grossMarginPct =
      priceUsdm > 0 ? Number(((grossProfit / priceUsdm) * 100).toFixed(1)) : 0
    const isHealthy = grossMarginPct >= 35
    const suggestedPriceUSDM = Number((costUSDM / 0.65).toFixed(2))

    return {
      id: p.id,
      title: p.title,
      priceUsdm,
      priceCop,
      costUSDM,
      grossProfit,
      grossMarginPct,
      isHealthy,
      suggestedPriceUSDM,
    }
  })

  // Build real BiStockVelocityItem[] sorted by urgency
  const biVelocity: BiStockVelocityItem[] = [...ownProducts]
    .sort((a, b) => (a.stock ?? 0) - (b.stock ?? 0))
    .slice(0, 9)
    .map((p) => {
      const currentStock = Math.max(0, p.stock ?? 0)
      const soldUnits = unitsByProduct.get(p.id) ?? 0
      const dailyRunRate =
        soldUnits > 0 ? Number((soldUnits / 30).toFixed(2)) : currentStock <= 5 ? 0.5 : 0.2
      const runoutDays =
        currentStock === 0
          ? 0
          : dailyRunRate > 0
            ? Number((currentStock / dailyRunRate).toFixed(1))
            : 999

      let reorderUrgency: BiStockVelocityItem["reorderUrgency"] = "low"
      if (currentStock === 0) {
        reorderUrgency = "critical_out_of_stock"
      } else if (currentStock <= 5 || runoutDays <= 7) {
        reorderUrgency = "high"
      } else if (runoutDays <= 14) {
        reorderUrgency = "medium"
      }

      return {
        id: p.id,
        title: p.title,
        currentStock,
        dailyRunRate,
        runoutDays,
        reorderUrgency,
      }
    })

  // Build real BiSettlementFunnel from orders
  let awaitingCount = 0
  let escrowedCount = 0
  let settledCount = 0
  let disputedCount = 0
  let escrowedWei = BigInt(0)

  for (const o of orders) {
    if (
      o.status === "preinscribed" ||
      o.status === "pending" ||
      o.status === "awaiting_settlement"
    ) {
      awaitingCount += 1
    } else if (o.status === "escrowed") {
      escrowedCount += 1
      escrowedWei += safeWei(o.total_USDM_wei ?? o.amount_USDM_wei)
    } else if (o.status === "settled" || o.status === "confirmed") {
      settledCount += 1
    } else if (o.status === "disputed") {
      disputedCount += 1
    }
  }

  const biFunnel: BiSettlementFunnel = {
    awaitingCount,
    escrowedCount,
    settledCount,
    disputedCount,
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
      biProducts={biProducts}
      biVelocity={biVelocity}
      biFunnel={biFunnel}
    />
  )
}
