# LANARK Phase 0 (`T0.1`) — Browser & DOM Baseline Audit

**Date:** 2026-10-16  
**Auditor:** Subagent 1 (Browser & DOM Inspector)  
**Scope:** Static & DOM source inspection of `/home/jonesh/project-web/lanark-marketplace/app` and `/home/jonesh/project-web/lanark-marketplace/components`, route hierarchy (`/`, `/app`, `/dashboard`, `/wallet`, `/profile`), and exact baseline evidence of `BUG-1` and settlement/status copy strings (`sin tx`, `EN LIQUIDACIÓN`, `PAGO EN CURSO`, `POR APROBAR`).

---

## 1. Local Server & Visual Asset Baseline

- **Local Dev Server Status:** Checked active listening sockets (`ss -tulpn` for ports `3000`, `3001`, `8080`). No local Next.js dev server is currently running in the sandbox environment.
- **Existing Visual Assets in `docs/`:**
  - `docs/assets/hero.png` (1,570,982 bytes): Captures the `/` (Marketplace Home) route in dark mode (`#111418`), displaying:
    - Top sticky header (`LANARK`, `Marketplace`, `Surface`, `Dashboard`, `Cart`, `Wallet`, address pill `0x1a79...C5e9`, `CELO MAINNET`).
    - Hero section (`AGENTIC · USDM · COPM · CELO`, title `"An agent-driven wholesale marketplace"`, CTAs `"Sign in to browse"` and `"List inventory ->"`, 4-column feature strip: `SETTLEMENT: USDM on Celo`, `CATALOG: USD priced`, `CART & HISTORY: On-chain` [note: updated to `Off-chain` in current `app/page.tsx:179`], `SALES: On-chain`).
    - Store directory rail (`BROWSE BY STORE`: `All stores`, `Consumer Goods`, `Books`, `Tech & Gear`).
    - Live listings (`On the shelf today`, `897 of 1,245 items`) with per-seller horizontal rails (`VENDIDO POR Trinis`, `VENDIDO POR Smith & Co`) and uniform square product cards priced in `COPm`.
  - `docs/DOM_AUDIT_BASELINE.md` (previously 0 bytes, populated by this audit).
  - `docs/CHAIN_FACTS.md` (0 bytes, reserved for Subagent 2).

---

## 2. Complete File Inventory (`app/` & `components/`)

### 2.1 `app/` Directory Inventory (37 files)

| File Path | Type | Role / Responsibility |
|---|---|---|
| `app/layout.tsx` | Root Layout (RSC) | Configures fonts (`Geist`, `Geist_Mono`, `Instrument_Serif`), dark `ThemeProvider`, `FavoritesProvider`, `sonner` `Toaster`, and Vercel `Analytics`. |
| `app/globals.css` | Stylesheet | Global Tailwind CSS & dark theme tokens. |
| `app/error.tsx` | Error Boundary | Root route error boundary (`"use client"`). |
| `app/global-error.tsx` | Global Error Boundary | Root HTML error boundary (`"use client"`). |
| `app/loading.tsx` | Loading UI | Root suspense fallback skeleton. |
| `app/page.tsx` | Route `/` (RSC) | Public marketplace home: hero, store filter chips, category filter chips, per-store rails (`StoreRail`) or filtered grid (`ProductCard`, `MobileBand`). |
| `app/app/layout.tsx` | Layout `/app` (RSC) | Wraps `/app` in `<WalletProvider>` so agent checkout can invoke wagmi signing. |
| `app/app/page.tsx` | Route `/app` (RSC) | Auth-gated main agentic surface; reads `profiles.role` and renders `<Surface role={role} />`. |
| `app/app/error.tsx` | Error Boundary | Error boundary for `/app`. |
| `app/dashboard/layout.tsx` | Layout `/dashboard` (RSC) | Wraps `/dashboard` in `<WalletProvider>` for buyer `SettleOrderButton` and seller release actions. |
| `app/dashboard/page.tsx` | Route `/dashboard` (RSC) | Auth-gated role-branched dashboard: renders `<ShopkeeperDashboard>` for `shopkeeper` or `<DashboardAutoPay />` + `<ClientDashboard>` for `client`. |
| `app/dashboard/loading.tsx` | Loading UI | Suspense loading state for `/dashboard`. |
| `app/dashboard/error.tsx` | Error Boundary | Error boundary for `/dashboard`. |
| `app/wallet/layout.tsx` | Layout `/wallet` (RSC) | Wraps `/wallet` in `<WalletProvider>`. |
| `app/wallet/page.tsx` | Route `/wallet` (RSC) | Auth-gated Celo wallet management page; renders `<SiteHeader />` and `<WalletManage />`. |
| `app/wallet/loading.tsx` | Loading UI | Suspense loading state for `/wallet`. |
| `app/wallet/error.tsx` | Error Boundary | Error boundary for `/wallet`. |
| `app/profile/page.tsx` | Route `/profile` (RSC) | Auth-gated account & storefront settings; fetches `profiles`, `audit_log`, and `stores`, rendering `<ProfileSettings />`. |
| `app/profile/seller/page.tsx` | Route `/profile/seller` (RSC) | Legacy/skeleton seller profile page (`Seller Dashboard (Skeleton)`). |
| `app/cart/page.tsx` | Route `/cart` (RSC) | Auth-gated persistent cart view grouped by seller (`<CartView />`). |
| `app/chat/page.tsx` | Route `/chat` (RSC) | Standalone full-height agent chat page (`<SiteHeader />` + `<ChatUI role={role} />`). |
| `app/favorites/page.tsx` | Route `/favorites` (RSC) | Auth-gated saved products grid (`<ProductCard />`). |
| `app/marketplace/[id]/page.tsx` | Route `/marketplace/[id]` (RSC) | Product detail view + `<OfferForm />` (for buyers) or ownership notice (for shopkeepers). |
| `app/store/[slug]/page.tsx` | Route `/store/[slug]` (RSC) | Branded single-seller storefront page with product grid. |
| `app/auth/login/layout.tsx` | Layout `/auth/login` (RSC) | Wraps login route in `<WalletShell>`. |
| `app/auth/login/page.tsx` | Route `/auth/login` (RSC) | Role-selection + wallet/social SIWE login screen (`<LoginPanel />`). |
| `app/auth/login/loading.tsx` | Loading UI | Suspense fallback for `/auth/login`. |
| `app/auth/error/page.tsx` | Route `/auth/error` (RSC) | Static sign-in error page. |
| `app/auth/callback/route.ts` | API Route (`GET`) | Supabase OAuth/magic-link code exchange callback. |
| `app/api/auth/nonce/route.ts` | API Route (`GET`) | Generates SIWE nonce in `auth_nonces`. |
| `app/api/auth/wallet/route.ts` | API Route (`POST`) | Verifies EOA / EIP-1271 SCA signature, provisions Supabase user + `profiles` + `smart_wallets` with locked `role`. |
| `app/api/chat/route.ts` | API Route (`POST`) | Streaming AI SDK chat endpoint (`azureChatModel` + `buildTools`). |
| `app/api/state/route.ts` | API Route (`GET`) | Returns live JSON snapshot (`role`, `primaryAddress`, `offers`, `orders`, `products`, `reputation`) for `<StateBoard />`. |
| `app/api/trace/route.ts` | API Route (`GET`) | Returns recent `agent_actions` rows for `<AgentPulse />` and `<AgentTrace />`. |
| `app/api/shopping-list/route.ts` | API Route (`GET/POST/PUT/DELETE`) | CRUD for persistent `carts` and `cart_items`. |
| `app/api/favorites/route.ts` | API Route (`GET/POST/DELETE`) | CRUD for user `favorites`. |
| `app/api/pef/route.ts` | API Route (`POST`) | Creates `purchase_execution_flash` records with salted `keccak256` `address_hash`. |
| `app/api/transcribe/route.ts` | API Route (`POST`) | Audio transcription endpoint for voice input. |
| `app/api/health/route.ts` | API Route (`GET`) | Healthcheck endpoint. |
| `app/api/admin/sync-dummyjson/route.ts` | API Route (`POST`) | Catalog sync utility endpoint. |
| `app/actions/auth.ts` | Server Actions | `signOut` action. |
| `app/actions/checkout.ts` | Server Actions | `checkoutCart(shippingAddress)` (calls `checkout_cart` RPC -> `preinscribed`) and `authorizeOrder(orderId)` (`preinscribed` -> `pending`). |
| `app/actions/offers.ts` | Server Actions | `placeOffer` and `decideOffer` (creates order in `pending` when offer is `accepted`). |
| `app/actions/orders.ts` | Server Actions | `confirmOrder(orderId)` (`pending` -> `awaiting_settlement` via `settlement.initiate`) and `advanceFulfillment(orderId, action)`. |
| `app/actions/products.ts` | Server Actions | `createProduct`, `updateProduct`, `toggleProductActive`, `deleteProduct`. |
| `app/actions/profile.ts` | Server Actions | `updateProfile`, `updateStore`, `updatePhone`. |
| `app/actions/settlement.ts` | Server Actions | `prepareSettlement(orderId)`, `stageDepositTx(orderId, txHash)`, `recordDeposit(orderId, txHash)`, `releaseOrder(orderId)`. |

### 2.2 `components/` Directory Inventory (82 files)

| File Path | Component Type | Used In / Purpose |
|---|---|---|
| `components/site-header.tsx` | Server Component | Sticky top navbar across `/`, `/dashboard`, `/wallet`, `/profile`, `/cart`, `/chat`, `/favorites`, `/marketplace/[id]`, `/store/[slug]`. Note: **NOT** rendered inside `/app` (`app/app/page.tsx`). |
| `components/agent-pulse.tsx` | Client Component | Adaptive polling indicator in `SiteHeader` (`GET /api/trace?limit=1`), links to `/app`. |
| `components/wallet-pill.tsx` | Server Component | Header pill showing bound `primary_address` + `Celo` badge (or `No wallet`), links to `/wallet`. |
| `components/surface.tsx` | Client Component | Main split-pane container for `/app`: renders `<AgentCheckoutSettle />` (for clients), `<ChatUI />`, `<StateBoard />`, and mobile bottom tab bar (`Chat` / `State`). |
| `components/chat-ui.tsx` | Client Component | AI chat interface (`useChat` -> `/api/chat`), voice dictation (`useVoiceInput`), role-based prompt suggestions, tool status pills (`ToolPart`), and auto-detection of `tool-authorizeOrder` (`extractAuthorizedOrderId`). |
| `components/state-board.tsx` | Client Component | Live state sidebar in `/app` polling `GET /api/state`: shows Identity card, Reputation/Offers stats, Offers list, Orders list, and Inventory/Top listings. |
| `components/agent-checkout-settle.tsx` | Client Component | Headless/banner trigger in `/app` that watches for `tool-authorizeOrder` output (`status === "pending"`) and invokes `useSettleOrder`. |
| `components/agent-trace.tsx` | Client Component | Timeline of `agent_actions` (`GET /api/trace?limit=20`). Currently unused in `Surface` by design (`surface.tsx:19-20`). |
| `components/product-card.tsx` | Server Component | Uniform square marketplace card with `FavoriteButton`, `SettleBadge`, `ProductQuickView`, `StockBadge`, and `AddToListButton`. |
| `components/product-quick-view.tsx` | Client Component | Radix Dialog modal previewing product details from `ProductCard`. |
| `components/store-rail.tsx` | Server Component | Horizontal scrollable per-store product band on `/`. |
| `components/offer-form.tsx` | Client Component | Bid form on `/marketplace/[id]` invoking `placeOffer`. |
| `components/shopping-list.tsx` | Client Component | Standalone shopping list test widget (`/api/shopping-list`). |
| `components/cart/cart-view.tsx` | Client Component | Multi-store grouped cart view; runs `checkoutCart` + `authorizeOrder` and redirects to `/dashboard?pay=${firstOrderId}`. |
| `components/dashboard/shopkeeper.tsx` | Server Component | Seller dashboard: 6 business KPI cards, 4 secondary KPIs, active order fulfillment queue (`Pedidos · gestión`), 3 analytics panels (`Más vendidos`, `Sin movimiento`, `Inventario crítico`), incoming offers, and inventory list. |
| `components/dashboard/client.tsx` | Client Component | Buyer dashboard: 3 KPI stats (`Open offers`, `Completed orders`, `Spent (USDm)`), `Open offers` list, and `Order history` list with action buttons (`AuthorizeOrderButton`, `SettleOrderButton`, `ReleaseOrderButton`). |
| `components/dashboard/auto-pay.tsx` | Client Component | Reads `?pay=orderId` query param on `/dashboard` and mounts `<SettleOrderButton orderId={orderId} autoRun />`. |
| `components/dashboard/authorize-order.tsx` | Client Component | Button (`"Autorizar pago"`) calling `authorizeOrder(orderId)` and redirecting to `/dashboard?pay=${orderId}`. |
| `components/dashboard/settle-order.tsx` | Client Component | `SettleOrderButton` (`"Pagar ahora"` -> `useSettleOrder`) and `ReleaseOrderButton` (`"Confirmar recepción"` / `"Liberar pago"` -> `releaseOrder`). |
| `components/dashboard/confirm-order.tsx` | Client Component | Legacy off-chain `ConfirmOrderButton` (`"Confirm & pay"` -> `confirmOrder` in `app/actions/orders.ts`). Currently not imported by `client.tsx`. |
| `components/dashboard/order-fulfillment.tsx` | Client Component | Shopkeeper fulfillment transition buttons (`Rechazar`, `Aceptar`, `Preparar`, `Despachar`, `Marcar entregado`) calling `advanceFulfillment`. |
| `components/dashboard/offer-decision.tsx` | Client Component | Shopkeeper `Reject` / `Accept` buttons for pending offers (`decideOffer`). |
| `components/dashboard/new-product-dialog.tsx` | Client Component | Dialog form for `createProduct`. |
| `components/dashboard/edit-product-dialog.tsx` | Client Component | Dialog form for `updateProduct`. |
| `components/dashboard/product-actions.tsx` | Client Component | Dropdown + confirmation dialog for `toggleProductActive` and `deleteProduct`. |
| `components/wallet/manage.tsx` | Client Component | `/wallet` main view: bound address badge, `CopyAddress` box, 3 on-chain stats (`Live balance` USDm, `Gas (CELO)`, `Network`), MiniPay / AppKit session controls. |
| `components/profile/profile-settings.tsx` | Client Component | `/profile` forms: Identity (`displayName`, `PhoneField`), locked `Role` badge, shopkeeper `Store` form (`storeName`, `taxId`), and `Activity log` (`audit_log`). |
| `components/auth/login-panel.tsx` | Client Component | Step 1 role radio selector (`I'm buying` / `I'm selling`) + Step 2 `<WalletSignIn role={role} />`. |
| `components/auth/wallet-sign-in.tsx` | Client Component | Connects via Reown AppKit or MiniPay, signs SIWE nonce, posts to `/api/auth/wallet`, redirects to `/dashboard`. |
| `components/favorites/favorites-provider.tsx` | Client Component | React context caching favorite product IDs across cards. |
| `components/providers/wallet-provider.tsx` | Client Component | `next/dynamic` (`ssr: false`) loader for `WalletShell`. |
| `components/providers/wallet-shell.tsx` | Client Component | Client wrapper reading `document.cookie` and mounting `ReownProvider`. |
| `components/providers/reown-provider.tsx` | Client Component | Initializes `@reown/appkit/react` singleton, `WagmiProvider`, `QueryClientProvider`, and `<MiniPayAutoConnect />`. |
| `components/providers/minipay-autoconnect.tsx` | Client Component | Silently connects injected EIP-1193 provider when `useIsMiniPay()` is true. |
| `components/providers/theme-provider.tsx` | Client Component | `next-themes` wrapper used in `app/layout.tsx`. |
| `components/theme-provider.tsx` | Client Component | Duplicate `next-themes` wrapper (unused; `app/layout.tsx` imports `components/providers/theme-provider.tsx`). |
| `components/ui/*` (46 files) | UI Primitives | Shadcn/Radix primitives plus custom marketplace UI (`add-to-list.tsx`, `favorite-button.tsx`, `mobile-band.tsx`, `phone-field.tsx`, `auto-rail.tsx`). |

---

## 3. Route-by-Route Component Hierarchy & State Rendering Audit

### 3.1 Route `/` — `app/page.tsx` (Public Marketplace)

```text
RootLayout (app/layout.tsx)
└── Home (app/page.tsx) [Server Component, force-dynamic]
    ├── SiteHeader (components/site-header.tsx) [Server Component]
    │   ├── Cart Link + badge (if user && role !== "shopkeeper")
    │   ├── AgentPulse (components/agent-pulse.tsx) [Client: polls /api/trace?limit=1]
    │   ├── WalletPill (components/wallet-pill.tsx) [Server: shows primary_address]
    │   └── User DropdownMenu (Surface, Dashboard, Cart, Favorites, Wallet, Profile, Sign out)
    ├── Hero <section> (copy.hero.*, 4-stat <dl>: Settlement="USDm on Celo", Catalog="USD priced", Cart & history="Off-chain", Sales="On-chain")
    ├── Store Directory Rail <section> (StoreChip links `/?store={slug}`)
    ├── Category Rail <section> (CategoryChip links `/?category={name}`)
    ├── Listings <section>
    │   ├── [if list.length === 0] Empty shelves card ("Reset filters")
    │   ├── [if showRails && rails.length > 0] StoreRail (components/store-rail.tsx)
    │   │   └── ProductCard (components/product-card.tsx)
    │   │       ├── FavoriteButton (components/ui/favorite-button.tsx)
    │   │       ├── SettleBadge (product.settle_token)
    │   │       ├── ProductQuickView (components/product-quick-view.tsx)
    │   │       └── AddToListButton (components/ui/add-to-list.tsx)
    │   └── [else (filtered)]
    │       ├── MobileBand (components/ui/mobile-band.tsx) [md:hidden]
    │       └── Desktop Grid of ProductCard [hidden md:grid]
    └── Footer ("Lanark · agentic" | "Celo · 42220")
```

- **Data Queries (`app/page.tsx:17-89`):** Parallel reads from `public_catalog` (active products + store brand metadata) and `stores` (`active = true`).

---

### 3.2 Route `/app` — `app/app/page.tsx` (Agentic Surface)

```text
RootLayout (app/layout.tsx)
└── AppLayout (app/app/layout.tsx)
    └── WalletProvider (components/providers/wallet-provider.tsx) [dynamic ssr:false]
        └── WalletShell -> ReownProvider -> MiniPayAutoConnect
            └── MainSurfacePage (app/app/page.tsx) [Server Component, redirects to /auth/login?next=/app if unauthenticated]
                └── Surface (components/surface.tsx) [Client Component, props: { role }]
                    ├── [if role === "client"] AgentCheckoutSettle (components/agent-checkout-settle.tsx)
                    │   └── useSettleOrder(onDone) [hooks/use-settle-order.ts]
                    ├── ChatUI (components/chat-ui.tsx) [props: { role, embedded: true, onActivity, onAuthorizedOrder }]
                    │   ├── Role suggestions (SUGGESTIONS_BY_ROLE[role])
                    │   ├── Message list -> ToolPart (humanized Spanish tool status badges) + Assistant/User text
                    │   └── Composer (Textarea + Mic button via useVoiceInput + Send button)
                    ├── StateBoard (components/state-board.tsx) [props: { refreshKey: tick }]
                    │   ├── Identity Card (role + shortAddress(primaryAddress) or "no wallet")
                    │   ├── 2-Stat Grid ("Reputation", "Open offers" / "Pending offers")
                    │   ├── Section: "Offers on your shop" / "Your offers"
                    │   ├── Section: "Orders" (renders orderStatusLabel(o.status) badge + tx link or " · sin tx")
                    │   └── Section: "Inventory" / "Top listings"
                    └── Mobile Bottom Navigation (<nav className="lg:hidden">: "Chat" | "State")
```

- **Notable Structural Observation on `/app`:** `app/app/page.tsx` returns `<Surface role={role} />` directly **without** `<SiteHeader />`, whereas `<Surface>` uses `h-[calc(100svh-3.5rem)]` (`components/surface.tsx:28`) assuming a `3.5rem` (`h-14`) header height.
- **State Synchronization:** Every completed tool call or message stream in `ChatUI` (`components/chat-ui.tsx:59-79`) increments `tick` in `Surface`, triggering `StateBoard` to re-fetch `GET /api/state` (`components/state-board.tsx:71-93`).

---

### 3.3 Route `/dashboard` — `app/dashboard/page.tsx` (Role-Branched Console)

```text
RootLayout (app/layout.tsx)
└── DashboardLayout (app/dashboard/layout.tsx)
    └── WalletProvider (components/providers/wallet-provider.tsx)
        └── DashboardPage (app/dashboard/page.tsx) [Server Component, redirects to /auth/login?next=/dashboard]
            ├── SiteHeader (components/site-header.tsx)
            ├── [Branch A: role === "shopkeeper"]
            │   └── ShopkeeperDashboard (components/dashboard/shopkeeper.tsx)
            │       ├── Header (Shopkeeper · shortAddress, store?.name ?? "Inventory & offers", NewProductDialog)
            │       ├── Primary KPI Grid (6 <Stat> cards: Ingresos (USDm), Ventas hoy, Ventas 7 días, Ticket promedio, Pedidos, Clientes)
            │       ├── Secondary KPI Grid (4 <Stat> cards: Listings activos, Ofertas pendientes, Por aprobar, Inventario crítico)
            │       ├── Section "Pedidos · gestión" (activeOrders where fulfillment_status in pending_review|accepted|preparing|dispatched)
            │       │   ├── Payment Pill: PAYMENT_LABEL[o.status] ("pago en curso", "por autorizar", "pagada (garantía)", etc.)
            │       │   ├── Fulfillment Pill: FULFILLMENT_LABEL[f] ("por aprobar", "aceptada", "en preparación", "despachada")
            │       │   ├── Explorer Links: "pago ↗" (deposit_tx_hash || tx_hash), "liberado ↗" (release_tx_hash)
            │       │   ├── [if o.status === "escrowed"] ReleaseOrderButton (label="Liberar pago")
            │       │   └── OrderFulfillmentActions (Rechazar / Aceptar / Preparar / Despachar / Marcar entregado)
            │       ├── 3-Panel Analytics Grid ("Más vendidos", "Sin movimiento", "Inventario crítico")
            │       ├── Section "Ofertas dirigidas a ti" -> OfferDecisionButtons (Reject / Accept)
            │       └── Section "Tu inventario" -> EditProductDialog + ProductActions + live/paused badge
            └── [Branch B: role === "client"]
                ├── DashboardAutoPay (components/dashboard/auto-pay.tsx)
                │   └── [if ?pay=orderId] SettleOrderButton (autoRun=true)
                └── ClientDashboard (components/dashboard/client.tsx)
                    ├── Header ("Client · shortAddress", "Your trades", links to /chat and /)
                    ├── 3-Stat Grid ("Open offers", "Completed orders", "Spent (USDm)")
                    ├── Section "Open offers" (StatusPill for offer status)
                    └── Section "Order history"
                        ├── Order Title + purchase_ref
                        ├── Amount (USDm + COPm) + Explorer Link (`shortAddress(o.tx_hash) ↗` or `"sin tx"`)
                        ├── [if o.status === "preinscribed"] AuthorizeOrderButton ("Autorizar pago")
                        ├── [if o.status === "pending" || o.status === "awaiting_settlement"] SettleOrderButton ("Pagar ahora")
                        ├── [if o.status === "escrowed"] ReleaseOrderButton ("Confirmar recepción")
                        └── StatusPill (status label: "por autorizar", "por pagar", "en garantía", "completado")
```

---

### 3.4 Route `/wallet` — `app/wallet/page.tsx` (Wallet Management)

```text
RootLayout (app/layout.tsx)
└── WalletLayout (app/wallet/layout.tsx)
    └── WalletProvider (components/providers/wallet-provider.tsx)
        └── WalletPage (app/wallet/page.tsx) [Server Component, redirects to /auth/login?next=/wallet]
            ├── SiteHeader (components/site-header.tsx)
            └── <main>
                ├── Header ("Wallet", "Your Celo wallet", USDm settlement description)
                └── WalletManage (components/wallet/manage.tsx) [Client Component]
                    ├── Bound Account Card ("Bound to your Sablon account", boundAddress, role badge, guest badge, Switch network / Open AppKit button)
                    │   └── CopyAddress (full address `<code>`, copy button, block explorer link, mismatch warning if connected != bound)
                    ├── 3-Stat On-Chain Read Grid (reads via `publicClient()` against `settlementToken()` and `getBalance`)
                    │   ├── Stat: "Live balance" (`${balance} USDm` + Refresh button)
                    │   ├── Stat: "Gas (CELO)" (`${native} CELO`)
                    │   └── Stat: "Network" (`${chain.name} · ${chain.id}` or `Celo Mainnet · 42220`)
                    ├── Zero-balance helper banner (`copy.wallet.waitingShopkeeper` or `copy.wallet.waitingClient`)
                    └── Live Wallet Session Card (MiniPay notice, or "Open AppKit", or connected address + Account / Networks / Disconnect buttons)
```

---

### 3.5 Route `/profile` — `app/profile/page.tsx` (Account & Store Settings)

```text
RootLayout (app/layout.tsx)
└── ProfilePage (app/profile/page.tsx) [Server Component, redirects to /auth/login?next=/profile]
    ├── SiteHeader (components/site-header.tsx)
    └── ProfileSettings (components/profile/profile-settings.tsx) [Client Component]
        ├── Header ("Profile settings", "Your account")
        ├── Identity & Role Form (handleIdentitySubmit -> updatePhone + updateProfile)
        │   ├── Identity Section (Wallet address, Display name Input, Mobile number PhoneField default +57 CO)
        │   ├── Role Section (Locked badge: "Shopkeeper" or "Client" + "locked")
        │   └── Submit Button ("Save changes")
        ├── [if isShopkeeper] Store Form (handleStoreSubmit -> updateStore)
        │   ├── Business name Input (required, max 80)
        │   ├── Tax ID (NIT/RUT) Input (optional, off-chain)
        │   ├── Storefront slug display (`/?store=${store.slug}`)
        │   └── Submit Button ("Save store" / "Create store")
        └── Activity Log Section (`audit_log` entries with field diff chips `key -> val.to`)
```

---

## 4. Exact Baseline Evidence: Target Strings & `BUG-1`

### 4.1 Exact Occurrences of Target Copy Strings (`sin tx`, `EN LIQUIDACIÓN`, `PAGO EN CURSO`, `POR APROBAR`)

| Target String (Rendered DOM) | Source Literal in Code | Exact File Path & Line Number | Enclosing Component & DOM Element | Styling / Case Transformation | Trigger Condition |
|---|---|---|---|---|---|
| **`· sin tx`** | `" · sin tx"` | `components/state-board.tsx:190` | `StateBoard` -> `<Section label="Orders">` -> `<Row secondary={...}>` (`components/state-board.tsx:170-196`) | Rendered inside `<div className="truncate font-mono text-[10px] text-muted-foreground">` (`line 263`). Lowercase `" · sin tx"`. | `o.tx_hash` is `null` or empty (`!o.tx_hash` at `line 177`). |
| **`SIN TX`** (`sin tx`) | `"sin tx"` | `components/dashboard/client.tsx:152` | `ClientDashboard` -> `Order history` `<ul>` -> `<li>` (`components/dashboard/client.tsx:122-170`) | Rendered inside `<span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">` (`line 136`). CSS `uppercase` transforms `"sin tx"` to **`SIN TX`** in the DOM. | `o.tx_hash` is `null` or empty (`!o.tx_hash` at `line 142`). Note: ignores `o.deposit_tx_hash` and `o.release_tx_hash`. |
| **`EN LIQUIDACIÓN`** (`En liquidación`) | `return "En liquidación"` | `components/state-board.tsx:54` | `orderStatusLabel(status)` (`lines 47-64`), passed to `<Row badge={orderStatusLabel(o.status)} />` (`line 194`) | Rendered inside `<span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-muted-foreground">` (`lines 267-269`). CSS `uppercase` transforms `"En liquidación"` to **`EN LIQUIDACIÓN`**. | `o.status === "awaiting_settlement"` (`line 53`). |
| **`en liquidación`** (Agent tool summary) | `"La orden quedó en liquidación. Aún no se ha movido dinero; te avisaremos al confirmarse."` | `lib/agent/tools.ts:1078` | `buildTools` -> `confirmOrder` tool execute return payload (`lines 1063-1080`) | Returned as tool output `summary` to the LLM in `/api/chat`, which echoes it in the assistant chat bubble (`components/chat-ui.tsx:268-277`). | Agent invokes `confirmOrder({ orderId })`, updating `orders.status` to `"awaiting_settlement"` (`line 1074`). |
| **`PAGO EN CURSO`** (`pago en curso`) | `awaiting_settlement: "pago en curso"` | `components/dashboard/shopkeeper.tsx:39` | `PAYMENT_LABEL` map (`lines 36-47`), rendered in `ShopkeeperDashboard` via `<Pill tone={PAYMENT_TONE(o.status)} text={PAYMENT_LABEL[o.status] ?? o.status} />` (`line 183`) | Rendered inside `<span className="rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest ${tone}">` (`lines 366-370`) with amber tone `border-amber-500/40 text-amber-400` (`line 360`). CSS `uppercase` transforms `"pago en curso"` to **`PAGO EN CURSO`**. | Order in shopkeeper's active queue has `o.status === "awaiting_settlement"`. |
| **`POR APROBAR`** (`por aprobar` pill) | `pending_review: "por aprobar"` | `components/dashboard/shopkeeper.tsx:17` | `FULFILLMENT_LABEL` map (`lines 16-24`), rendered in `ShopkeeperDashboard` via `<Pill tone={FULFILLMENT_TONE[f] ?? ""} text={FULFILLMENT_LABEL[f] ?? f} />` (`line 184`) | Rendered inside `<Pill>` (`lines 366-370`) with `uppercase` class and amber tone `border-amber-500/40 text-amber-400` (`line 27`). CSS `uppercase` transforms `"por aprobar"` to **`POR APROBAR`**. | `(o.fulfillment_status ?? "pending_review") === "pending_review"` (`lines 163, 184`). |
| **`POR APROBAR`** (`Por aprobar` KPI card) | `<Stat label="Por aprobar" value={toReview.toString()} accent />` | `components/dashboard/shopkeeper.tsx:151` | `ShopkeeperDashboard` -> Secondary KPIs `<section>` (`lines 148-153`) | Rendered inside `<Stat>` (`lines 413-415`): `<span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>`. CSS `uppercase` transforms `"Por aprobar"` to **`POR APROBAR`**. | Always rendered on shopkeeper dashboard; counts active orders where `(o.fulfillment_status ?? "pending_review") === "pending_review"` (`lines 85-87`). |

---

### 4.2 Complete Cross-Surface Order Status & Label Matrix

Because each surface defines its own status-to-label dictionary, the same database row (`orders.status` + `orders.fulfillment_status` + `orders.tx_hash`) renders differently across `/app` (`StateBoard`), `/dashboard` (`ClientDashboard`), and `/dashboard` (`ShopkeeperDashboard`):

| DB `orders.status` | `/app` `StateBoard` (`components/state-board.tsx:47-64`) | `/dashboard` `ClientDashboard` (`components/dashboard/client.tsx:214-244`) | `/dashboard` `ShopkeeperDashboard` (`components/dashboard/shopkeeper.tsx:36-47`) | Client Action Button (`components/dashboard/client.tsx:156-168`) |
|---|---|---|---|---|
| `preinscribed` | `POR AUTORIZAR` (`"Por autorizar"`, `L50`) | `POR AUTORIZAR` (`"por autorizar"`, `L230`) | `POR AUTORIZAR` (`"por autorizar"`, `L37`) | `<AuthorizeOrderButton>` (`"Autorizar pago"`, `L157-159`) |
| `pending` | `AUTORIZADA` (`"Autorizada"`, `L52`) | `POR PAGAR` (`"por pagar"`, `L231`) | `PAGO PENDIENTE` (`"pago pendiente"`, `L38`) | `<SettleOrderButton>` (`"Pagar ahora"`, `L160-163`) |
| `awaiting_settlement` | **`EN LIQUIDACIÓN`** (`"En liquidación"`, `L54`) | **`POR PAGAR`** (`"por pagar"`, `L232`) | **`PAGO EN CURSO`** (`"pago en curso"`, `L39`) | `<SettleOrderButton>` (`"Pagar ahora"`, `L160-163`) |
| `escrowed` | **`ESCROWED`** *(missing case in switch, falls through to `default` at `L61-62`)* | `EN GARANTÍA` (`"en garantía"`, `L233`) | `PAGADA (GARANTÍA)` (`"pagada (garantía)"`, `L40`) | `<ReleaseOrderButton>` (`"Confirmar recepción"`, `L164-166`) |
| `settled` | **`SETTLED`** *(missing case in switch, falls through to `default` at `L61-62`)* | `COMPLETADO` (`"completado"`, `L234`) | `PAGADA` (`"pagada"`, `L42`) | None |
| `confirmed` | `CONFIRMADA` (`"Confirmada"`, `L56`) | `COMPLETADO` (`"completado"`, `L235`) | `PAGADA` (`"pagada"`, `L43`) | None |
| `submitted` | `ENVIADA` (`"Enviada"`, `L58`) | `SUBMITTED` *(no label override, `L241`)* | `ENVIADA` (`"enviada"`, `L41`) | None |
| `failed` | `FALLIDA` (`"Fallida"`, `L60`) | `FAILED` *(no label override, `L241`)* | `FALLIDA` (`"fallida"`, `L44`) | None |
| `disputed` | `DISPUTED` *(default `L62`)* | `DISPUTED` *(no label override, `L241`)* | `EN DISPUTA` (`"en disputa"`, `L45`) | None |
| `cancelled` | `CANCELLED` *(default `L62`)* | `CANCELLED` *(no label override, `L241`)* | `CANCELADA` (`"cancelada"`, `L46`) | None |

---

### 4.3 Technical Root-Cause Trace of `BUG-1` (Why Orders Park in `awaiting_settlement` / `EN LIQUIDACIÓN` / `PAGO EN CURSO` with `sin tx`)

1. **Path 1 — AI Agent Chat Flow (`app/api/chat/route.ts` + `lib/agent/tools.ts`):**
   - In `app/api/chat/route.ts:69`, the system prompt instructs the LLM to run the full sequence:
     `checkoutCart(shippingAddress) -> authorizeOrder(orderId) -> confirmOrder(orderId)`.
   - `checkoutCart` (`lib/agent/tools.ts:988-1015`) calls RPC `checkout_cart`, creating the order with `status = 'preinscribed'`, `fulfillment_status = 'pending_review'` (`POR APROBAR`), and `tx_hash = null` (`sin tx`).
   - `authorizeOrder` (`lib/agent/tools.ts:1018-1060`) checks buyer cUSD balance and updates `orders.status = 'pending'` (`line 1055`).
   - `confirmOrder` (`lib/agent/tools.ts:1063-1080`) immediately updates `orders.status = 'awaiting_settlement'` (`line 1074`) in the database **without deploying an escrow contract or requesting a wallet signature**, and returns `summary: "La orden quedó en liquidación. Aún no se ha movido dinero; te avisaremos al confirmarse."` (`line 1078`).
   - Meanwhile, `extractAuthorizedOrderId` in `components/agent-checkout-settle.tsx:43-59` only triggers `useSettleOrder` if it sees `tool-authorizeOrder` output; if the user is on `/chat` (which does not mount `AgentCheckoutSettle` or `WalletProvider`—see `app/chat/page.tsx:23-28`), or if `prepareSettlement` falls back to off-chain mode, no wallet prompt ever occurs.

2. **Path 2 — `prepareSettlement` Off-Chain Fallback (`app/actions/settlement.ts` + `hooks/use-settle-order.ts`):**
   - When a buyer clicks `"Pagar ahora"` (`SettleOrderButton` in `components/dashboard/settle-order.tsx:74`) or lands on `/dashboard?pay={orderId}` from `CartView.placeOrder` (`components/cart/cart-view.tsx:139`), `useSettleOrder.settle(orderId)` (`hooks/use-settle-order.ts:56`) calls Server Action `prepareSettlement(orderId)` (`app/actions/settlement.ts:58`).
   - At `app/actions/settlement.ts:82`, `prepareSettlement` checks `if (isWorkerConfigured())` (`lib/settlement/escrow.ts:62-63`: `Boolean(process.env.LANARK_WORKER_PRIVATE_KEY && process.env.LANARK_ESCROW_FACTORY)`).
   - When `isWorkerConfigured()` is `false` (or when `prepareSettlement` falls into the off-chain branch at `app/actions/settlement.ts:141-172`), the server action updates `orders.status = "awaiting_settlement"` (`line 161`) with `tx_hash = null` and returns `{ ok: true, mode: "offchain", status: "awaiting_settlement" }` (`lines 163-168`).
   - In `hooks/use-settle-order.ts:74-79`, `if (prep.mode === "offchain")` resets `phase` to `"idle"`, fires toast `"Tu orden quedó en cola de liquidación. Te avisaremos al confirmarse."`, and returns early **before** `writeContractAsync` (`approve` / `deposit`) is ever called.
   - Result in DOM:
     - `/app` `StateBoard` renders **`EN LIQUIDACIÓN`** (`components/state-board.tsx:54`) and **`· sin tx`** (`components/state-board.tsx:190`).
     - `/dashboard` `ClientDashboard` renders **`SIN TX`** (`components/dashboard/client.tsx:152`) and **`POR PAGAR`** (`components/dashboard/client.tsx:232`).
     - `/dashboard` `ShopkeeperDashboard` renders **`PAGO EN CURSO`** (`components/dashboard/shopkeeper.tsx:39`) and **`POR APROBAR`** (`components/dashboard/shopkeeper.tsx:17, 151`).

3. **Path 3 — Legacy `confirmOrder` Server Action (`app/actions/orders.ts:18-91`):**
   - `confirmOrder(orderId)` in `app/actions/orders.ts:70-83` calls `settlement.initiate(...)` (`lib/settlement/offchain.ts:50-60` or `lib/settlement/onchain.ts:80-101`). Both providers unconditionally return `status: "awaiting_settlement"` with no `txHash`, writing `status = "awaiting_settlement"` and leaving `tx_hash = null`.

4. **Path 4 — `/api/state` Query & `StateBoard` Projection Gaps (`app/api/state/route.ts` + `components/state-board.tsx`):**
   - `app/api/state/route.ts:43-48` selects only `id,qty,amount_cusd_wei,status,tx_hash,created_at,products(title)` from `orders`.
   - Cart-checkout orders (`checkout_cart` RPC) store line items in `order_items` and total in `total_cusd_wei`, leaving `orders.product_id = null`. Consequently, in `StateBoard` (`components/state-board.tsx:173`), `pickTitle(o.products)` evaluates to `"—"` for multi-item/cart orders.
   - `StateBoard` (`components/state-board.tsx:47-64`) lacks switch cases for `"escrowed"` and `"settled"`.
   - `ClientDashboard` (`components/dashboard/client.tsx:129`) also reads `o.products?.title ?? "Order"` (from `app/dashboard/page.tsx:106` `select("*, products(title, image_url)")`), which is `null` for cart orders (falls back to generic `"Order"`), and checks only `o.tx_hash` (`line 142`) rather than `o.deposit_tx_hash ?? o.tx_hash`.
