export type Role = "client" | "shopkeeper" | "system_worker" | "admin" | "SystemWorker" | "Admin"

export type WalletKind = "guest" | "sca" | "eoa"

export interface Profile {
  id: string
  display_name: string | null
  role: "client" | "shopkeeper"
  is_guest: boolean
  primary_address: string | null
  wallet_address: string | null
  email: string | null
  reown_user_id: string | null
  google_subject_id: string | null
  telegram_user_id: string | null
  phone: string | null
  phone_country: string | null
  created_at: string
  updated_at: string
}

export interface SmartWallet {
  id: string
  user_id: string
  address: string
  kind: WalletKind
  chain_id: number
  created_at: string
}

export type StoreKycStatus =
  | "pending"
  | "pending_review"
  | "under_review"
  | "verified"
  | "rejected"
  | "restricted"

export type PaymentRail = "celo_onchain" | "pse_colombia"

export interface Store {
  id: string
  owner_id: string
  name: string
  slug: string | null
  description: string | null
  logo_url: string | null
  banner_url?: string | null
  country: string | null
  country_code?: string | null
  kyc_status?: StoreKycStatus | null
  onboarding_stage?: string | null
  celo_rail_status?: string | null
  fiat_split_status?: string | null
  city?: string | null
  neighborhood?: string | null
  business_rubro?: string | null
  internal_tax_code?: string | null
  prep_time_minutes?: number | null
  department_code?: string | null
  municipality_code?: string | null
  latitude?: number | null
  longitude?: number | null
  delivery_coverage?: string | null
  business_category?: string | null
  ciiu_code?: string | null
  tax_id: string | null
  active: boolean
  created_at: string
  updated_at: string
}

export type ProductSource = "native" | "external"

export interface Product {
  id: string
  shopkeeper_id: string | null
  title: string
  description: string | null
  image_url: string | null
  price_cents: number
  compare_at_price_cents?: number | null
  promo_ends_at?: string | null
  currency: string
  settle_token: string
  stock: number
  active: boolean
  source: ProductSource
  external_id: string | null
  category: string | null
  brand: string | null
  thumbnail_url: string | null
  rating: number | null
  discount_percentage: number | null
  tags: string[] | null
  price_USDM: number | null
  price_cop: number | null
  sku?: string | null
  variant?: string | null
  subcategory?: string | null
  season_tag?: string | null
  negotiable?: boolean | null
  created_at: string
  // present when read from the public_catalog view (store brand, Rappi/Amazon style)
  store_id?: string | null
  store_name?: string | null
  store_slug?: string | null
  store_country?: string | null
  store_city?: string | null
  store_rubro?: string | null
  store_category?: string | null
  store_ciiu?: string | null
  store_logo_url?: string | null
  store_country_code?: string | null
  store_department_code?: string | null
  store_municipality_code?: string | null
}

export type OfferStatus =
  | "pending"
  | "accepted"
  | "rejected"
  | "expired"
  | "settled"

export interface Offer {
  id: string
  product_id: string
  client_id: string
  qty: number
  amount_USDM_wei: string
  status: OfferStatus
  created_at: string
  decided_at: string | null
}

export type OrderStatus =
  | "preinscribed"
  | "pending"
  | "submitted"
  | "awaiting_settlement"
  | "escrowed"
  | "settled"
  | "confirmed"
  | "failed"
  | "disputed"
  | "cancelled"

export type OrderSource = "offer" | "direct" | "agent"

// Seller-side operational lifecycle, kept separate from the payment/chain
// `status` above so settlement state and fulfillment state never collide.
export type FulfillmentStatus =
  | "pending_review"
  | "accepted"
  | "preparing"
  | "dispatched"
  | "delivered"
  | "rejected"
  | "cancelled"

export interface Order {
  id: string
  offer_id: string | null
  product_id: string | null
  client_id: string
  shopkeeper_id: string
  qty: number
  amount_USDM_wei: string
  tx_hash: string | null
  user_op_hash: string | null
  status: OrderStatus
  fulfillment_status?: FulfillmentStatus
  source?: OrderSource
  total_USDM_wei?: string | null
  shipping_address?: string | null
  purchase_ref?: string | null
  escrow_address?: string | null
  deposit_tx_hash?: string | null
  release_tx_hash?: string | null
  settled_at?: string | null
  payment_rail?: PaymentRail | null
  external_payment_ref?: string | null
  protocol_fee_bps?: number | null
  gross_cop?: number | null
  protocol_fee_cop?: number | null
  seller_net_cop?: number | null
  created_at: string
  confirmed_at: string | null
}

export interface DailyStoreSalesMetric {
  store_id: string
  shopkeeper_id: string
  metric_date: string
  orders_count: number
  gross_cop: number
  protocol_fee_cop: number
  seller_net_cop: number
  avg_ticket_cop: number
  celo_onchain_orders: number
  celo_onchain_gross_cop: number
  pse_colombia_orders: number
  pse_colombia_gross_cop: number
}

export interface OrderItem {
  id: string
  order_id: string
  product_id: string
  shopkeeper_id: string | null
  store_id: string | null
  title_snapshot: string
  quantity: number
  unit_price_cents: number
  currency: string
  unit_price_USDM_wei: string
  line_total_USDM_wei: string
  created_at: string
}
