# Architectural Survey & Design Specification: UI/UX Evolution, Senior BI AI Agent & Open-Source Notification Connector

**Document**: `analysis.md`  
**Date**: 2026-10-16  
**Investigator**: Teamwork Explorer (`explorer_survey_ui_notify`)  
**Target Surface**: LANARK Phase 1+ ("Rappi Descentralizado" on Celo Mainnet `42220` settling in 18-decimal `USDm`)  
**Referenced Constraints**: `ORIGINAL_REQUEST.md`, `GEMINI.md`, `AGENTS.md`, `docs/DOM_AUDIT_BASELINE.md`, `docs/CHAIN_FACTS.md`, `docs/PROGRESS.md`

---

## 1. Executive Summary & Survey Scope

This report delivers a comprehensive forensic survey and architectural blueprint across three interconnected systems of LANARK:
1. **"Rappi Descentralizado" UI Evolution & Instant Shopkeeper Onboarding**:
   - Modernizing `/`, `/app`, `/profile/seller`, `/dashboard`, and `components/state-board.tsx` into a high-conversion, mobile-first decentralized commerce experience.
   - Integrating official **LANARK Monogram Branding** (`/public/lanark-logo.png` & inline SVG `LanarkLogo` / `LanarkMonolith3D`) and high-FOMO marketing micro-interactions with **zero-lag CSS 3D & isometric SVG transforms** (0 Three.js / WebGL bloat).
   - Eliminating `BUG-1` visual drift (`sin tx`, `EN LIQUIDACIÓN`, `PAGO EN CURSO`) by aligning UI boards directly with verified on-chain `LanarkEscrow` state (`deposit_tx_hash`, `release_tx_hash`, `State.Funded = 1`, `State.Released = 2`).
   - Transforming `/profile/seller` from an empty skeleton into a 3-step instant merchant onboarding engine (Store Registration -> Bodega Catalog Setup -> Dual COPm/USDm Pricing Bands).
2. **Senior Business Intelligence AI Agent & Dashboard Module**:
   - Designing an enterprise-grade BI Copilot equipped with 5 specialized tools (`getStorePerformance`, `analyzeMargins`, `getStockVelocity`, `getPricingBandAdvice`, `getSettlementConversionMetrics`).
   - Providing deterministic analytics for GMV, AOV, margin optimization, stock velocity, and on-chain escrow settlement conversion rates.
3. **Open-Source Configurable Notification Connector**:
   - De-vendorizing `lib/notify/` from hardcoded Twilio SMS and WhatsApp Graph API endpoints into a clean Hexagonal `NotificationPort`.
   - Introducing the `ArcWebhookAdapter` (HMAC-SHA256 signed payloads), `SseWebPushAdapter`, and `OnChainAttestationAdapter` for order lifecycle events (`accepted`, `preparing`/`packed`, `dispatched`, `delivered`, `settled`).
   - Guaranteeing zero hardcoded keys/URLs, zero paid SMS requirements, and honest delivery status reporting in UI (`"Aviso enviado"` vs `"Aviso pendiente"` / `{ ok: false, error: "provider_not_configured" }`).

---

## 2. "Rappi Descentralizado" UI Evolution & Dark Editorial Design System

### 2.1 Current Route Topology & Forensic DOM Audit

| Route | File Path | Current Status | Issues & Architectural Debt |
|---|---|---|---|
| **`/`** (Marketplace Home) | `app/page.tsx` | Functional SSR marketplace | English-only static copy (`copy.hero.*`); lacks neighborhood delivery badges, local speed radius ("30-45 min Chapinero"), and instant shopkeeper onboarding CTA; missing official monogram logo; standard static rails. |
| **`/app`** (Main Surface) | `app/app/page.tsx`, `components/surface.tsx` | Split-pane chat + state | Does not render `SiteHeader`; mobile navigation lacks visual depth; `StateBoard` suffers from `BUG-1` (`sin tx`, `EN LIQUIDACIÓN`); missing 3D perspective hero/status cues. |
| **`/profile/seller`** | `app/profile/seller/page.tsx` | **Empty skeleton** (`lines 26-58`) | Displays static dummy headers ("Seller Dashboard (Skeleton)", "Sales summary will appear here"); completely lacks onboarding forms, store creation, or catalog setup. |
| **`/dashboard`** | `app/dashboard/page.tsx`, `components/dashboard/shopkeeper.tsx`, `components/dashboard/client.tsx` | Role-branched dashboard | `ClientDashboard` renders `SIN TX` (`line 152`) and lacks `escrowed` links; `ShopkeeperDashboard` displays `PAGO EN CURSO` (`line 39`) for unconfirmed orders; contains forbidden `any` casts (`lines 84, 129, 290`). |
| **`StateBoard`** | `components/state-board.tsx` | Polling sidebar (`GET /api/state`) | `pickTitle(rel: any)` contains `: any`; lacks switch cases for `"escrowed"` and `"settled"` in `orderStatusLabel` (`lines 47-64`); displays `" · sin tx"` (`line 190`) whenever `tx_hash` is null even if `deposit_tx_hash` exists. |

### 2.2 Eliminating `BUG-1` & Truthful Blockchain Reconciliation

In Phase 0, `docs/DOM_AUDIT_BASELINE.md` cataloged the technical root causes of `BUG-1`. In the UI presentation layer, `BUG-1` manifests in three specific components:

1. **`components/state-board.tsx:47-64, 177-194`**:
   - *Current Code*:
     ```typescript
     function orderStatusLabel(status: string): string {
       switch (status) {
         case "preinscribed": return "Por autorizar"
         case "pending": return "Autorizada"
         case "awaiting_settlement": return "En liquidación" // BUG-1: optimistic/fake label
         case "confirmed": return "Confirmada"
         case "submitted": return "Enviada"
         case "failed": return "Fallida"
         default: return status // "escrowed" and "settled" render raw English strings!
       }
     }
     // Line 177-192:
     {o.tx_hash ? (
       <a href={explorerTxUrl(o.tx_hash)} ...>tx {o.tx_hash.slice(0, 8)} ↗</a>
     ) : (
       " · sin tx" // BUG-1: displays "sin tx" even when deposit_tx_hash is present!
     )}
     ```
   - *Target Resolution*:
     - Map `awaiting_settlement` honestly to `"Por pagar (en espera de depósito)"`.
     - Explicitly handle `escrowed` -> `"En garantía (fondos en escrow)"`.
     - Explicitly handle `settled` -> `"Pagada y liberada"`.
     - Check `const activeTx = o.deposit_tx_hash ?? o.tx_hash ?? o.release_tx_hash`. Only if all are null render `" · pendiente de firma"`, never an unlinked `"sin tx"` on paid orders.

2. **`components/dashboard/client.tsx:142-154, 229-236`**:
   - *Current Code*:
     ```typescript
     {o.tx_hash ? (
       <a href={explorerTxUrl(o.tx_hash)} ...>{shortAddress(o.tx_hash)} ↗</a>
     ) : (
       "sin tx" // BUG-1: ignores deposit_tx_hash
     )}
     ```
   - *Target Resolution*:
     - Link `o.deposit_tx_hash ?? o.tx_hash` with tooltip `"Depósito en garantía"` and `o.release_tx_hash` with `"Liberación al comercio"`.
     - Update `StatusPill`: `awaiting_settlement` = `"Por pagar"`, `escrowed` = `"En garantía"`, `settled` = `"Completada"`.

3. **`components/dashboard/shopkeeper.tsx:36-47, 185-204`**:
   - *Current Code*:
     ```typescript
     const PAYMENT_LABEL: Record<string, string> = {
       awaiting_settlement: "pago en curso", // Renders as "PAGO EN CURSO"
       escrowed: "pagada (garantía)",
       settled: "pagada",
       ...
     }
     ```
   - *Target Resolution*:
     - `awaiting_settlement` -> `"Esperando depósito del comprador"`.
     - Surface the explicit Celo block explorer links for both deposit and release transactions.

### 2.3 Dark Editorial Design System & Styling Tokens

LANARK employs an architectural cypherpunk / dark editorial aesthetic built on Tailwind CSS v4 and `oklch` color spaces:

```css
/* Dark Editorial Tokens — app/globals.css */
:root, .dark {
  --background: oklch(0.135 0.008 264);        /* #0A0A0C — Deep Obsidian Ground */
  --foreground: oklch(0.965 0.005 264);        /* #F5F5F5 — Architectural White */
  --card: oklch(0.165 0.01 264);              /* #121215 — Monolithic Elevated Surface */
  --card-foreground: oklch(0.965 0.005 264);
  --border: oklch(0.245 0.012 264);            /* #232328 — Chiseled Divider Line */
  --muted: oklch(0.22 0.01 264);
  --muted-foreground: oklch(0.66 0.02 264);    /* #8E8E93 — Editorial Meta Text */
  --accent: oklch(0.74 0.18 145);              /* #35D07F — Celo Electric Green */
  --accent-foreground: oklch(0.135 0.008 264);
  --destructive: oklch(0.62 0.21 28);          /* #E5484D — Terracotta */
  --destructive-foreground: oklch(0.98 0.01 28);
}
```

#### Typography Trinity
- **Headings & Editorial Display**: `Instrument Serif` (`font-serif`, `leading-[0.95]`, `tracking-tight`). Expresses institutional credibility, luxury editorial feel, and non-generic financial poise.
- **Body & Actions**: `Geist Sans` (`font-sans`, `text-sm`, `leading-relaxed`). Maximum legibility across small mobile screens.
- **Numbers, Tokens & Hashes**: `Geist Mono` (`font-mono`, `text-[10px]`, `tracking-widest`, `tabular-nums`). Absolute mechanical alignment for `USDm`, `COPm`, transaction hashes, and wei values.

### 2.4 Official LANARK Monogram Branding & Zero-Lag 3D Graphics

#### 1. Official Monogram Asset
The official LANARK visual identity consists of the architectural brutalist white (`#F5F5F5`) triangular/L-A monogram on deep obsidian (`#0A0A0C`), stored at `/public/lanark-logo.png`.
- **Image Asset**: Served via `/lanark-logo.png` (PNG format, high DPI).
- **Inline SVG Component (`LanarkLogo`)**: Clean vector asset for zero layout shift, infinite crisp scaling, and CSS fill-color inheritance (`currentColor` or `var(--foreground)`).
- **Placement**:
  - `components/site-header.tsx`: In place of plain text `"LANARK"`, rendered as a 28x28px monogram paired with `Instrument Serif` logotype and `"CELO MAINNET 42220"` pill.
  - `app/page.tsx` (Hero): Rendered as a prominent 64x64px or 80x80px isometric emblem.
  - `components/surface.tsx` & `app/auth/login/page.tsx`: Embedded as the authoritative brand watermark.

#### 2. High-FOMO Marketing Strategy & Zero-Lag CSS 3D Animations
To eliminate user churn, avoid bloated JavaScript 3D engines (e.g. Three.js / WebGL which add 600KB+ to bundle sizes and cause frame-drops on low-end Android mobile devices common in Latin America), all visual depth is achieved via **Hardware-Accelerated CSS 3D Perspective Transforms and Isometric SVG Layers**:

```tsx
// components/ui/lanark-monolith-3d.tsx
export function LanarkMonolith3D({ className }: { className?: string }) {
  return (
    <div className={`relative perspective-1000 group ${className}`}>
      {/* Specular Ambient Glow */}
      <div 
        aria-hidden 
        className="absolute -inset-4 bg-gradient-to-r from-accent/20 via-transparent to-accent/10 rounded-full blur-2xl opacity-40 group-hover:opacity-75 transition-opacity duration-700 pointer-events-none" 
      />
      {/* 3D Extruded Monolith Container */}
      <div className="relative transform-gpu preserve-3d transition-transform duration-500 ease-out group-hover:rotate-x-12 group-hover:-rotate-y-12 group-hover:scale-105">
        {/* Shadow Layer */}
        <div className="absolute inset-0 translate-z-[-20px] rounded-2xl bg-black/60 blur-lg" />
        
        {/* Base Layer / Facet */}
        <div className="relative rounded-2xl border border-border/80 bg-gradient-to-b from-card to-[#0A0A0C] p-6 shadow-2xl backdrop-blur-md">
          <svg viewBox="0 0 100 100" className="w-full h-full fill-foreground drop-shadow-[0_4px_12px_rgba(53,208,127,0.25)]">
            {/* Architectural Triangular Monogram Geometry */}
            <path d="M50 10 L85 75 L70 75 L50 38 L30 75 L15 75 Z" />
            <path d="M38 80 L62 80 L50 96 Z" className="fill-accent" />
          </svg>
          
          {/* Subtle Dynamic Specular Sweep */}
          <div className="absolute inset-0 rounded-2xl bg-gradient-to-tr from-transparent via-white/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none" />
        </div>
      </div>
    </div>
  )
}
```

#### 3. High-FOMO Growth & Conversion Triggers
- **Live Celo Mainnet Ticker**: Real-time counter pill: `"42220 Mainnet Verified · 0% Marketplace Take Rate · $0 Gas Abstraction"`.
- **"Tu Tienda en Minutos" Onboarding Banner**: Persistent high-visibility callout on `/`:
  - *"Vende en Lanark sin comisiones de intermediarios (0% vs 25%-35% en Rappi). Pagos en USDm directo a tu billetera."*
- **Instant Neighborhood Delivery Badges**: Cards feature badges such as `"Entrega Local 30-45m"`, `"Garantía On-Chain Celo"`, and `"Pago Contra-Entrega / Escrow"`.

---

## 3. Instant Shopkeeper Onboarding Flow Specification

### 3.1 Gaps in Current System
Currently:
1. `app/profile/seller/page.tsx` is completely non-functional (returns placeholder JSX).
2. `app/actions/products.ts:54-63` creates products **without binding `store_id`**, meaning listings are orphaned unless a store existed prior and was manually updated.
3. Role locks in `app/actions/profile.ts:43-45` prevent a user signed in as `client` from creating a store without signing out and re-authenticating as `shopkeeper`.

### 3.2 3-Step Instant Onboarding Journey

```
┌────────────────────────────────────────────────────────────────────────┐
│ Step 1: Store Brand & Identity                                         │
│  - Store Name (e.g., "Panadería Don Pedro", "Droguería Chapinero")     │
│  - Auto-generated Slug (e.g., "panaderia-don-pedro")                   │
│  - Neighborhood / Zone selector (Chapinero, Poblado, Usaquén, etc.)    │
│  - Tax ID / NIT (optional for off-chain billing)                       │
├────────────────────────────────────────────────────────────────────────┤
│ Step 2: Bodega Catalog Setup (Instant Templates & Custom Items)        │
│  - One-Click Essentials Catalog (Café, Arepas, Huevos, Leche, Snacks)  │
│  - Custom Item Quick-Add (Title, Description, Initial Stock)          │
│  - Curated Unsplash/Local Image Presets                                │
├────────────────────────────────────────────────────────────────────────┤
│ Step 3: Pricing & Settlement Band Configuration                        │
│  - Dual COPm / USDm Calculator (Live conversion at COP_PER_USD = 4000) │
│  - Negotiation Band Floor: 82%–100% floor lock (anti-dumping guard)    │
│  - Estimated Margin Target (e.g. 30% margin protection alert)          │
├────────────────────────────────────────────────────────────────────────┤
│ Completion -> Instant Redirect to /dashboard with Live Storefront      │
└────────────────────────────────────────────────────────────────────────┘
```

### 3.3 New Server Action Contract: `createStoreAndOnboard`

```typescript
// app/actions/onboarding.ts
"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"

const OnboardingSchema = z.object({
  storeName: z.string().min(2).max(80),
  description: z.string().max(300).optional(),
  neighborhood: z.string().min(2).max(60),
  taxId: z.string().max(40).optional().nullable(),
  products: z.array(
    z.object({
      title: z.string().min(2).max(120),
      description: z.string().max(500).optional(),
      priceCop: z.number().positive(),
      stock: z.number().int().min(1),
      category: z.string().min(2),
      imageUrl: z.string().url().optional(),
    })
  ).min(1, "Debes agregar al menos un producto a tu catálogo inicial"),
})

export type OnboardingInput = z.infer<typeof OnboardingSchema>

export async function createStoreAndOnboard(input: OnboardingInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login?next=/profile/seller")

  const parsed = OnboardingSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Datos inválidos" }
  }

  // 1. Ensure user has shopkeeper role; if currently client, transition profile
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "shopkeeper") {
    await supabase.from("profiles").update({ role: "shopkeeper" }).eq("id", user.id)
  }

  // 2. Create Store with unique slug
  const baseSlug = input.storeName
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)

  const { data: store, error: storeErr } = await supabase
    .from("stores")
    .insert({
      owner_id: user.id,
      name: input.storeName.trim(),
      slug: `${baseSlug}-${user.id.slice(0, 4)}`,
      description: input.description ?? `Tienda de barrio en ${input.neighborhood}`,
      tax_id: input.taxId ?? null,
      active: true,
    })
    .select()
    .single()

  if (storeErr || !store) {
    return { ok: false as const, error: "No se pudo registrar la tienda: " + storeErr?.message }
  }

  // 3. Batch create initial product catalog with linked store_id
  const productRows = input.products.map((p) => ({
    shopkeeper_id: user.id,
    store_id: store.id,
    title: p.title.trim(),
    description: p.description ?? null,
    price_cents: Math.round(p.priceCop * 100),
    currency: "COP",
    stock: p.stock,
    category: p.category.toLowerCase(),
    image_url: p.imageUrl ?? null,
    active: true,
  }))

  const { error: prodErr } = await supabase.from("products").insert(productRows)
  if (prodErr) {
    return { ok: false as const, error: "Tienda creada pero falló el catálogo: " + prodErr.message }
  }

  revalidatePath("/dashboard")
  revalidatePath("/profile/seller")
  revalidatePath("/")
  return { ok: true as const, storeSlug: store.slug }
}
```

---

## 4. Senior Business Intelligence AI Agent & Dashboard Module

### 4.1 Business Intelligence Core Pillars

A shopkeeper on LANARK operates a business at the intersection of local fiat commerce (`COPm`) and Web3 settlement (`USDm` on Celo). The Senior BI Agent acts as their principal financial officer, providing deterministic analytics across five dimensions:

```
┌────────────────────────────────────────────────────────────────────────┐
│ 1. Store Performance Analysis                                          │
│    - Gross Merchandise Value (GMV) in USDm & COPm                      │
│    - Average Order Value (AOV / Ticket Promedio)                       │
│    - Time Windows: 24h, 7d, 30d, All-Time                             │
│    - Customer Cohort Retention (New vs Recurring Buyers)               │
├────────────────────────────────────────────────────────────────────────┤
│ 2. COPm / USDm Pricing Bands & FX Drift                                │
│    - Real-time exchange projection at COP_PER_USD (default 4000)       │
│    - Enforce 82%–100% floor rule for buyer negotiation                 │
│    - Sensitivity analysis when peso exchange rates fluctuate          │
├────────────────────────────────────────────────────────────────────────┤
│ 3. Margin Optimization                                                 │
│    - Gross Margin % = (Price - Cost) / Price                           │
│    - High-margin hero products vs margin drag                          │
│    - Pricing recommendations to preserve 25%–40% net margin            │
├────────────────────────────────────────────────────────────────────────┤
│ 4. Stock Velocity & Inventory Run-Out Forecast                         │
│    - Daily/Weekly unit velocity: units_sold / days                     │
│    - Run-out days estimate: current_stock / daily_velocity             │
│    - Critical stock alerts (<7 days) vs Stagnant Stock (>14 days)      │
├────────────────────────────────────────────────────────────────────────┤
│ 5. On-Chain Settlement Conversion (Settlement Funnel)                  │
│    - Inscribed -> Authorized -> Escrowed (Funded) -> Settled (Released)│
│    - Conversion % and drop-off identification                          │
│    - Settlement latency: time from deposit_tx_hash to release_tx_hash  │
└────────────────────────────────────────────────────────────────────────┘
```

### 4.2 Senior BI Copilot Tool Suite Specification

All tools are implemented in `lib/agent/tools.ts` using strict `ai` SDK `tool({...})` definitions with runtime `zod` validation and zero `any` types:

#### 1. `getStorePerformance`
- **Purpose**: Computes comprehensive top-line revenue, order counts, average ticket, and buyer loyalty metrics across standardized time windows.
- **Parameters**:
  ```typescript
  z.object({
    timeframe: z.enum(["today", "week", "month", "all"]).default("week"),
  })
  ```
- **Returns**:
  ```typescript
  {
    timeframe: "today" | "week" | "month" | "all";
    gmvUsdm: string;        // Human decimal string, e.g. "124.50"
    gmvCopm: string;        // Formatted COP, e.g. "COPm 498.000"
    totalOrders: number;
    completedOrders: number;
    aovUsdm: string;
    conversionRatePct: number;
    newCustomersCount: number;
    recurringCustomersCount: number;
  }
  ```

#### 2. `analyzeMargins`
- **Purpose**: Calculates product-level gross margin percentages, identifies underpriced inventory, and evaluates the impact of discount offers on profitability.
- **Parameters**:
  ```typescript
  z.object({
    productId: z.string().uuid().optional(),
    targetMarginPct: z.number().min(5).max(90).default(30),
  })
  ```
- **Returns**:
  ```typescript
  {
    targetMarginPct: number;
    products: Array<{
      id: string;
      title: string;
      priceCop: number;
      priceUsdm: number;
      estimatedCostCop: number;
      grossMarginPct: number;
      marginHealth: "healthy" | "critical" | "underpriced";
      recommendedPriceCop: number;
    }>;
    summary: string;
  }
  ```

#### 3. `getStockVelocity`
- **Purpose**: Analyzes inventory sales velocity over rolling 7-day and 30-day windows, estimates days until stockout, and flags dead stock.
- **Parameters**:
  ```typescript
  z.object({
    criticalDaysThreshold: z.number().int().positive().default(7),
  })
  ```
- **Returns**:
  ```typescript
  {
    criticalRestock: Array<{
      id: string;
      title: string;
      currentStock: number;
      dailyVelocity: number;
      daysRemaining: number;
    }>;
    stagnantStock: Array<{
      id: string;
      title: string;
      currentStock: number;
      daysWithoutSale: number;
      recommendedAction: string; // e.g. "Aplicar descuento del 10% dentro de la banda 82%-100%"
    }>;
    healthyCount: number;
  }
  ```

#### 4. `getPricingBandAdvice`
- **Purpose**: Formulates compliant price adjustments and discount guidelines respecting the authoritative 82%–100% negotiation floor.
- **Parameters**:
  ```typescript
  z.object({
    productId: z.string().uuid(),
    proposedDiscountPct: z.number().min(0).max(50).optional(),
  })
  ```
- **Returns**:
  ```typescript
  {
    productId: string;
    title: string;
    currentListPriceUsdm: number;
    currentListPriceCop: number;
    negotiationFloorUsdm: number; // 82% of list price
    negotiationFloorCop: number;
    isCompliant: boolean;
    advice: string;
  }
  ```

#### 5. `getSettlementConversionMetrics`
- **Purpose**: Audits the complete on-chain escrow settlement funnel, tracking drop-offs between cart checkout, payment authorization, escrow funding, and seller payout.
- **Parameters**:
  ```typescript
  z.object({
    lookbackDays: z.number().int().positive().default(30),
  })
  ```
- **Returns**:
  ```typescript
  {
    funnel: {
      preinscribedCount: number;
      pendingAuthorizedCount: number;
      escrowedFundedCount: number;
      settledReleasedCount: number;
    };
    conversionRates: {
      inscribedToFundedPct: number;
      fundedToSettledPct: number;
      overallConversionPct: number;
    };
    unsettledEscrowBalanceUsdm: string;
    averageSettlementHours: number;
  }
  ```

### 4.3 Senior BI System Prompt Specification
When a shopkeeper opens the chat or views the BI Copilot dashboard, the assistant persona is seeded with this authoritative directive:

```text
You are Lanark's Senior Business Intelligence Copilot for shopkeepers.
You are a senior commercial strategist and financial analyst specializing in Latin American retail,
decentralized escrow settlements on Celo (USDm), and Colombian peso (COPm) operational cash flows.

YOUR PRINCIPLES:
1. Speak in crisp, actionable, Spanish business terminology (márgenes brutos, ticket promedio, velocidad de rotación, stock muerto, embudo de liquidación).
2. Never speak in generic platitudes; ALWAYS ground advice in real numbers from the seller's store via your BI tools.
3. Every price quotation must include both COPm and USDm (at the operational rate COP_PER_USD = 4000).
4. Strictly enforce the 82%–100% negotiation band rule: never advise a shopkeeper to accept discounts below 82% of the catalog price.
5. In settlement analysis, clearly distinguish between "fondos en garantía" (LanarkEscrow Funded, State 1) and "fondos liberados" (Released, State 2). Never report unconfirmed orders as settled.
```

---

## 5. Open-Source Configurable Notification Connector

### 5.1 Audit of Existing `lib/notify/index.ts` Deficiencies

A direct inspection of `lib/notify/index.ts` reveals severe technical and vendor-lock risks:
1. **Hardcoded Vendor URLs**:
   - `lib/notify/index.ts:69`: `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json` hardcoded in source.
   - `lib/notify/index.ts:87`: `https://graph.facebook.com/v21.0/${phoneId}/messages` hardcoded in source.
2. **Paid Twilio SMS Dependency**:
   - System requires expensive SMS credits ($0.05–$0.12 per message in Colombia/LATAM) with zero fallback for open-source self-hosted webhook runners.
3. **Missing Webhook & ARC Support**:
   - Zero support for HTTP POST Webhooks or Agentic Relay / ARC Webhook signatures.
4. **Missing SSE / WebPush Channel**:
   - No browser push or Server-Sent Events bus for real-time buyer/seller toast updates.
5. **No Event Attestations**:
   - Order fulfillment lifecycle events (`accepted`, `preparing`/`packed`, `dispatched`, `delivered`, `settled`) are completely disconnected from the notification subsystem.
6. **Dishonest Delivery Status**:
   - When no provider is configured, it silently records `"queued"`, returning `{ status: "queued" }` without letting the UI know why it wasn't sent.

### 5.2 Hexagonal Architecture: `NotificationPort` & Adapters

```
┌────────────────────────────────────────────────────────────────────────┐
│ Domain Port: lib/domain/ports/notification.port.ts                     │
│  - dispatchNotification(event: NotificationEvent): Promise<Result>     │
├────────────────────────────────────────────────────────────────────────┤
│ Infrastructure Adapters:                                               │
│  ├── ArcWebhookAdapter (lib/infrastructure/notify/arc-webhook.ts)      │
│  │   - Dispatches HMAC-SHA256 signed JSON payloads to ARC_WEBHOOK_URL  │
│  ├── SseWebPushAdapter (lib/infrastructure/notify/sse-webpush.ts)      │
│  │   - Streams real-time events to active browser clients              │
│  ├── OnChainAttestationAdapter (lib/infrastructure/notify/attest.ts)   │
│  │   - Logs hashed event proof into order_events table                 │
│  └── CompositeNotificationAdapter (lib/infrastructure/notify/index.ts) │
│      - Dispatches across enabled adapters with fallback & audit logging│
└────────────────────────────────────────────────────────────────────────┘
```

#### 1. `NotificationPort` Interface
```typescript
// lib/domain/ports/notification.port.ts

export type OrderLifecycleEvent =
  | "accepted"
  | "preparing"
  | "dispatched"
  | "delivered"
  | "settled"

export interface NotificationEvent {
  orderId: string
  purchaseRef: string
  eventType: OrderLifecycleEvent
  recipientUserId: string
  recipientPhone?: string | null
  amountUsdm: string
  amountCopm: string
  txHash?: string | null
  timestamp: string
}

export type NotificationDeliveryStatus = 
  | { ok: true; provider: "arc_webhook" | "sse" | "webpush"; referenceId: string }
  | { ok: false; error: "provider_not_configured" | "network_error" | "delivery_failed"; details?: string }

export interface NotificationPort {
  notify(event: NotificationEvent): Promise<NotificationDeliveryStatus>
}
```

#### 2. `ArcWebhookAdapter` Implementation
```typescript
// lib/infrastructure/notify/arc-webhook.ts
import crypto from "crypto"
import type { NotificationEvent, NotificationDeliveryStatus } from "@/lib/domain/ports/notification.port"

export class ArcWebhookAdapter {
  private webhookUrl: string | undefined
  private secret: string | undefined

  constructor() {
    this.webhookUrl = process.env.ARC_WEBHOOK_URL
    this.secret = process.env.ARC_WEBHOOK_SECRET
  }

  async send(event: NotificationEvent): Promise<NotificationDeliveryStatus> {
    if (!this.webhookUrl) {
      return { ok: false, error: "provider_not_configured" }
    }

    try {
      const payloadString = JSON.stringify(event)
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Lanark-Event": event.eventType,
        "X-Lanark-Order-Id": event.orderId,
      }

      if (this.secret) {
        const signature = crypto
          .createHmac("sha256", this.secret)
          .update(payloadString)
          .digest("hex")
        headers["X-Lanark-Signature"] = `sha256=${signature}`
      }

      const res = await fetch(this.webhookUrl, {
        method: "POST",
        headers,
        body: payloadString,
        signal: AbortSignal.timeout(5000),
      })

      if (!res.ok) {
        return { ok: false, error: "delivery_failed", details: `HTTP ${res.status}` }
      }

      const data = await res.json().catch(() => ({}))
      return { 
        ok: true, 
        provider: "arc_webhook", 
        referenceId: (data as { id?: string }).id ?? `arc-${Date.now()}` 
      }
    } catch (err) {
      return { 
        ok: false, 
        error: "network_error", 
        details: err instanceof Error ? err.message : "Webhook fetch failed" 
      }
    }
  }
}
```

### 5.3 Environment Variables & `.env.example` Specification

The system introduces zero hardcoded endpoints and requires zero SMS costs:

```bash
# --- Open-Source Notification & Webhook Bus ---
# Optional provider: "arc_webhook", "sse", or leave blank for development mode.
NOTIFY_PROVIDER=arc_webhook
# Open-source destination URL for order state change webhook dispatch (e.g. n8n, self-hosted worker, Discord bot).
ARC_WEBHOOK_URL=
# HMAC-SHA256 signing secret for authenticating outbound ARC webhook requests.
ARC_WEBHOOK_SECRET=
# Optional WebPush VAPID subject for browser push notifications.
WEBPUSH_SUBJECT=mailto:admin@lanark.local
```

### 5.4 Honest UI Delivery Status Reporting

When a shopkeeper advances an order or a settlement completes, the UI displays an explicit status pill:
- **Provider Configured & Succeeded**:
  ```tsx
  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-emerald-400">
    <span className="h-1 w-1 rounded-full bg-emerald-400" />
    Aviso enviado
  </span>
  ```
- **Provider Unconfigured (`{ ok: false, error: "provider_not_configured" }`)**:
  ```tsx
  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-amber-400" title="Configura ARC_WEBHOOK_URL en .env para activar notificaciones automáticas">
    <span className="h-1 w-1 rounded-full bg-amber-400" />
    Aviso pendiente (sin conector)
  </span>
  ```

---

## 6. Strict TypeScript & Zero-Leniency Type Audit

The constitution strictly forbids `: any`, `as any`, `@ts-ignore`, and `@ts-expect-error`. Our codebase scan identified four key files in our survey area that contain violations:

### 6.1 Catalog of Existing Type Violations

1. **`components/dashboard/shopkeeper.tsx:290`**:
   - `Line 290`: `{(o as any).products?.title ?? "Item"}`
   - *Fix*: Define typed relation in `lib/types.ts`:
     ```typescript
     export interface OfferWithProduct extends Offer {
       products: { title: string; image_url?: string | null; currency?: string; price_cents?: number } | null
     }
     ```
2. **`components/dashboard/client.tsx:84, 129, 130`**:
   - `Line 84`: `const prod = (o as any).products`
   - `Line 129`: `{(o as any).products?.title ?? "Order"}`
   - `Line 130`: `{(o as any).purchase_ref ? ...}`
   - *Fix*: Type `OrderWithProduct` incorporating `purchase_ref: string | null` and `deposit_tx_hash: string | null`.
3. **`components/state-board.tsx:41, 83, 159, 173`**:
   - `Line 41`: `function pickTitle(rel: any): string`
   - `Line 83`: `catch (e: any)`
   - `Line 159`: `pickTitle((o as any).products)`
   - `Line 173`: `pickTitle((o as any).products)`
   - *Fix*: Type `rel: { title: string } | Array<{ title: string }> | null | undefined`, and catch as `catch (e: unknown)`.

---

## 7. Actionable Implementation Plan & File Decomposition

| Phase / Surface | Target Files | Primary Action | Acceptance Verification |
|---|---|---|---|
| **Branding & Visuals** | `components/ui/lanark-logo.tsx`, `components/site-header.tsx`, `app/page.tsx` | Create vector `LanarkLogo` & `LanarkMonolith3D` (CSS 3D perspective); bind `/lanark-logo.png`. | Visual rendering across header and hero with 0 layout shift and 60fps animations. |
| **BUG-1 Remediation** | `components/state-board.tsx`, `components/dashboard/client.tsx`, `components/dashboard/shopkeeper.tsx` | Add `escrowed` and `settled` cases; bind `deposit_tx_hash` / `release_tx_hash`; eliminate `sin tx` / `EN LIQUIDACIÓN`. | `grep -rnE "sin tx\|EN LIQUIDACIÓN\|PAGO EN CURSO" components/` returns 0 occurrences of false states. |
| **Instant Onboarding** | `app/profile/seller/page.tsx`, `app/actions/onboarding.ts` | Replace skeleton with 3-step merchant onboarding flow & server action. | Submitting onboarding creates store, registers catalog with `store_id`, and redirects to `/dashboard`. |
| **Senior BI Copilot** | `lib/agent/tools.ts`, `app/api/chat/route.ts`, `components/dashboard/bi-copilot.tsx` | Implement 5 BI tools with Zod validation and interactive dashboard widget. | BI tools return valid JSON calculations; `npm test` covers margin math and velocity calculations. |
| **Notification Port** | `lib/domain/ports/notification.port.ts`, `lib/notify/index.ts`, `lib/infrastructure/notify/*` | Refactor into Hexagonal `NotificationPort` with `ArcWebhookAdapter` and honest UI status pill. | Returns `{ ok: false, error: "provider_not_configured" }` when unconfigured; sends signed webhook when configured. |
| **Type Verification** | All touched files | Replace all `any` casts with explicit types. | `npx tsc --noEmit` exits `0`; `grep -rnE "(: any\b\|as any\b)"` on touched files returns 0. |

---
*End of Analysis Report.*
