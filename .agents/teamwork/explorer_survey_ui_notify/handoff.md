# Handoff Report: UI Evolution, Senior BI Copilot & Open-Source Notification Connector

**Agent**: `explorer_survey_ui_notify`  
**Working Directory**: `/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_ui_notify`  
**Target Milestone**: Phase 1 UI Evolution, Instant Onboarding, Senior BI Copilot & Hexagonal Notification Connector  
**Recipient**: Principal Orchestrator (`cb393fc7-1e92-4b86-841c-a5761a3d39a6`) & Implementation Agents

---

## 1. Observation

### 1.1 Brand Identity & Visual Assets
1. **Official Monogram Asset**:
   - Inspected `/home/jonesh/project-web/lanark-marketplace/public/lanark-logo.png` via `view_file`.
   - Asset is a high-resolution, architectural brutalist white (`#F5F5F5`) triangular/L-A geometric monogram set against deep obsidian (`#0A0A0C`).
   - `components/site-header.tsx:1-40` currently renders plain text `"LANARK"` without vector or image logo branding.
   - `app/page.tsx:142-191` hero section lacks vector monogram mark, 3D perspective depth, and neighborhood delivery markers.

### 1.2 UI Pages & Component Audit (`BUG-1` & Skeletons)
1. **Empty Seller Skeleton**:
   - In `app/profile/seller/page.tsx:26-58`:
     ```tsx
     26: <h1 className="text-2xl font-bold">Seller Dashboard (Skeleton)</h1>
     27: <p className="text-sm text-muted-foreground mt-2">Profile: {profile.display_name ?? '—'}</p>
     30: <h2 className="text-lg font-semibold">Overview</h2>
     31: <p className="text-sm text-muted-foreground">Sales summary and quick stats will appear here.</p>
     35: <h2 className="text-lg font-semibold">Products</h2>
     ...
     ```
     This route contains purely static dummy text with zero interactive forms, no store creation, and no catalog tools.
2. **`BUG-1` in `components/state-board.tsx`**:
   - Lines 47-64:
     ```tsx
     47: function orderStatusLabel(status: string): string {
     48:   switch (status) {
     49:     case "preinscribed": return "Por autorizar"
     50:     case "pending": return "Autorizada"
     51:     case "awaiting_settlement": return "En liquidación"
     52:     case "confirmed": return "Confirmada"
     53:     case "submitted": return "Enviada"
     54:     case "failed": return "Fallida"
     55:     default: return status
     56:   }
     57: }
     ```
     Cases for `"escrowed"` and `"settled"` are completely missing, falling through to English literals. `awaiting_settlement` renders `"En liquidación"` before any funds are moved.
   - Lines 189-192:
     ```tsx
     189:   ) : (
     190:     " · sin tx"
     191:   )}
     ```
     Renders `" · sin tx"` whenever `tx_hash` is null, completely ignoring `o.deposit_tx_hash` and `o.release_tx_hash`.
3. **`BUG-1` in `components/dashboard/client.tsx`**:
   - Lines 142-154:
     ```tsx
     142: {o.tx_hash ? (
     ...
     152: ) : (
     153:   "sin tx"
     154: )}
     ```
     CSS `uppercase` transforms line 152 to `SIN TX` in the DOM, ignoring valid on-chain escrow deposits.
4. **Forbidden `any` Casts**:
   - `components/dashboard/shopkeeper.tsx:290`: `{(o as any).products?.title ?? "Item"}`
   - `components/dashboard/client.tsx:84`: `const prod = (o as any).products`
   - `components/dashboard/client.tsx:129`: `{(o as any).products?.title ?? "Order"}`
   - `components/dashboard/client.tsx:130`: `{(o as any).purchase_ref ? ...}`
   - `components/state-board.tsx:41`: `function pickTitle(rel: any): string`
   - `components/state-board.tsx:83`: `catch (e: any)`

### 1.3 Business Intelligence Tooling Deficiencies
1. **Existing AI Agent Tools**:
   - In `lib/agent/tools.ts:73-1080`, 19 tools exist (`searchProducts`, `listCategories`, `listMyInventory`, `updateProduct`, `createProduct`, `deleteProduct`, `getMyOrders`, `getMyOffers`, `placeOffer`, `decideOffer`, `openDispute`, `setReminder`, `getReputation`, `getUSDMBalance`, `addToCart`, `viewCart`, `checkoutCart`, `authorizeOrder`, `confirmOrder`).
   - Exactly zero tools exist for store performance analysis, margin optimization, stock velocity, pricing bands, or on-chain settlement funnel conversion.

### 1.4 Notification Connector Deficiencies
1. **Hardcoded Vendor Code in `lib/notify/index.ts`**:
   - Line 69: `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`
   - Line 87: `https://graph.facebook.com/v21.0/${phoneId}/messages`
   - Line 120-134: `configuredProvider()` only tests `"twilio"` and `"whatsapp"`. If neither is configured, returns `{ status: "queued" }` with provider `"none"`.
   - Zero webhook URL parameters, zero HMAC signature verification, zero SSE / WebPush logic, zero connection to order lifecycle states (`accepted`, `preparing`, `dispatched`, `delivered`, `settled`).
2. **Zero Notification Configuration in `.env.example`**:
   - `.env.example:1-46` contains zero references to notification providers or webhook endpoints.

### 1.5 Baseline Compiler and Test Suite Status
- `npx tsc --noEmit` executed with code `0` (0 errors across the entire codebase).
- `npm test` (`node --test lib/pricing.test.mjs`) executed with code `0` (11 tests pass, 0 fail).

---

## 2. Logic Chain

1. **Brand Identity & Monogram Integration**:
   - *Observation 1.1*: An official brutalist monogram exists at `/public/lanark-logo.png` but is omitted from `SiteHeader`, hero, and auth screens.
   - *Logic*: By crafting a lightweight, zero-dependency inline vector `LanarkLogo` alongside an isometric `LanarkMonolith3D` utilizing CSS 3D perspective transforms (`preserve-3d`, `rotate-x`, `rotate-y`), we achieve instantaneous 60fps animations and high-FOMO brand positioning on mobile with 0KB WebGL overhead.
2. **BUG-1 Remediation**:
   - *Observation 1.2*: `StateBoard` and `ClientDashboard` hardcode `"sin tx"` and `"EN LIQUIDACIÓN"` because they only inspect `o.tx_hash` and lack switch cases for `"escrowed"` and `"settled"`.
   - *Logic*: In Phase 0, `CHAIN_FACTS.md` proved that escrow transactions populate `deposit_tx_hash` upon deposit and `release_tx_hash` upon release. Updating UI status tables to check `o.deposit_tx_hash ?? o.tx_hash` and mapping `awaiting_settlement` -> `"Por pagar"`, `escrowed` -> `"En garantía"`, and `settled` -> `"Pagada"` completely eliminates `BUG-1` visual drift.
3. **Instant Shopkeeper Onboarding**:
   - *Observation 1.2*: `app/profile/seller/page.tsx` is an empty skeleton, and `createProduct` does not set `store_id`.
   - *Logic*: Replacing this skeleton with a 3-step onboarding workflow (`createStoreAndOnboard` action) that validates the store name, creates the store record with a unique slug, sets the seller's initial bodega catalog with linked `store_id`, and configures pricing parameters provides a frictionless onboarding ramp for local merchants.
4. **Senior Business Intelligence Copilot**:
   - *Observation 1.3*: `lib/agent/tools.ts` has no analytical tools for sellers.
   - *Logic*: Introducing 5 dedicated Zod-validated tools (`getStorePerformance`, `analyzeMargins`, `getStockVelocity`, `getPricingBandAdvice`, `getSettlementConversionMetrics`) directly empowers shopkeepers to understand their GMV (in USDm & COPm), preserve gross margins, avoid stockouts, and audit on-chain escrow release latency.
5. **Hexagonal Notification Connector**:
   - *Observation 1.4*: `lib/notify/` hardcodes paid Twilio and WhatsApp URLs, violating the requirement for open-source zero-cost notifications.
   - *Logic*: Defining a pure domain `NotificationPort` and an `ArcWebhookAdapter` with HMAC-SHA256 signatures allows shopkeepers and clients to receive lifecycle events via open-source self-hosted webhooks (or SSE) without Twilio fees, honestly surfacing `"Aviso enviado"` vs `"Aviso pendiente (sin conector)"` in the UI.

---

## 3. Caveats

1. **Database Schema Constraints**:
   - The `orders` table already contains `deposit_tx_hash`, `release_tx_hash`, and `escrow_address` (added in `sql/2026_06_19_onchain_settlement.sql`). However, `app/api/state/route.ts:45` currently omits these columns in its `.select(...)` statement. That query must be updated to include `deposit_tx_hash,release_tx_hash,escrow_address` for `StateBoard` to receive them.
2. **Zero-PII Vault Isolation**:
   - Decrypting buyer delivery addresses is handled by the dedicated Vault subagent (`delivery_vault`). The UI components in our scope must only consume masked phone numbers (`+57 *** ** 40`) and obfuscated hashes (`address_hash`), leaving plaintext PII exclusively behind authorized, role-locked server actions.
3. **Network Mode**:
   - In offline/development mode, webhook dispatches will hit `provider_not_configured` unless `ARC_WEBHOOK_URL` is set in the local `.env.local`. The system must never throw exceptions when unconfigured.

---

## 4. Conclusion

1. **UI Evolution**: Modernize `/`, `/app`, `/profile/seller`, and `/dashboard` using the dark editorial design system, the official LANARK Monogram (`/public/lanark-logo.png` + `LanarkLogo` SVG), and zero-lag CSS 3D perspective animations (`LanarkMonolith3D`).
2. **BUG-1 Annihilation**: Eliminate all occurrences of false `sin tx`, `EN LIQUIDACIÓN`, and `PAGO EN CURSO` across `state-board.tsx`, `client.tsx`, and `shopkeeper.tsx` by verifying `deposit_tx_hash` and `release_tx_hash`.
3. **Instant Onboarding**: Replace `app/profile/seller/page.tsx` with a high-conversion 3-step bodega onboarding flow powered by `createStoreAndOnboard`.
4. **Senior BI Copilot**: Equip shopkeepers with the 5 BI analytical tools in `lib/agent/tools.ts` and an interactive dashboard module.
5. **Open-Source Notification Connector**: Refactor `lib/notify/` to implement `NotificationPort` with `ArcWebhookAdapter`, supporting ARC Webhook dispatches and honest UI delivery status badges.
6. **Strict TypeScript**: Cleanse all 7 identified `: any` and `as any` instances in the UI surfaces, maintaining 0 type errors.

---

## 5. Verification Method

To independently verify the findings and subsequent implementation:

1. **TypeScript Baseline Validation**:
   ```bash
   npx tsc --noEmit
   ```
   *Expected Result*: Exits with code `0` and `0` errors.

2. **Forbidden Type Suppression Audit**:
   ```bash
   grep -rnE "(@ts-ignore|@ts-expect-error|: any\b|as any\b)" components/state-board.tsx components/dashboard/client.tsx components/dashboard/shopkeeper.tsx
   ```
   *Expected Result*: Returns 0 matches after implementation refactor.

3. **DOM Status String Audit (BUG-1)**:
   ```bash
   grep -rnE "sin tx|EN LIQUIDACIÓN|PAGO EN CURSO" components/state-board.tsx components/dashboard/client.tsx components/dashboard/shopkeeper.tsx
   ```
   *Expected Result*: Returns 0 matches for false states.

4. **Hardcoded Vendor URL Audit**:
   ```bash
   grep -rnE "api\.twilio\.com|graph\.facebook\.com" lib/notify/
   ```
   *Expected Result*: Returns 0 matches after refactor to `NotificationPort` / `ArcWebhookAdapter`.

5. **Unit Test Execution**:
   ```bash
   npm test
   ```
   *Expected Result*: All pricing, escrow, and notification unit tests pass cleanly.

---
*End of Handoff Report.*
