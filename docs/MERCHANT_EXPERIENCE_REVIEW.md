# Merchant experience: implementation contract

## Owner decisions and precedence

The owner rejected the first product/aisle implementation using screenshots.
The replacement is a structural redesign, not a typography or border adjustment.
The latest instructions supersede the earlier municipality-picker and negotiable-product briefs:

- Buyers purchase at published prices. They cannot submit counteroffers.
- Merchants control prices. Promotions need an authoritative checkout model before they can be advertised.
- Location helps discovery automatically, approximately, and without persisting a visitor's location on the device.
- A missing local merchant must not make the available catalog disappear.
- Product, store and merchant experiences must remain usable on phones.
- No migrations are executed in this wave. Existing orders and offer history are preserved.

## Architecture and implementation boundaries

The current application is Next.js with Supabase operational storage and Celo
settlement. Separate domain responsibilities and explicit interfaces are useful
now. Moving each responsibility into a separately deployed service requires
measured operational need; this redesign does not distribute transactions across
new services.

| Owner | Files | Acceptance |
| --- | --- | --- |
| Product frontend | `components/product-{tile,rail,card}.tsx`, `store-rail.tsx`, `ui/mobile-band.tsx`, `ui/favorite-button.tsx`, `components/catalog/*`, `app/globals.css` | Consistent product baselines, visible purchase controls, honest media fallback, native scroll, no fabricated discounts |
| Store frontend | `app/store/[slug]/*`, `components/store/*`, `app/marketplace/[id]/*`, `components/offer-form.tsx`, `components/ui/add-to-list.tsx` | Intentional small catalogs, real store identity, functional product purchase path, no regateo |
| Discovery frontend | `app/page.tsx`, `marketplace-hero-banner.tsx`, `components/marketplace/*`, `components/location/*`, `lib/geo.ts`, `lib/location/region.ts`, `app/api/geo/*`, `test/location.test.mjs`, `site-header.tsx` | IP guess works without a directory; correction actually changes discovery; no location cookie/storage; available stores remain visible |
| Merchant frontend | `components/dashboard/{shopkeeper-workspace,shopkeeper,bi-copilot,client,offer-decision,sales-series-chart}.tsx`, `workspace/*` | Operational daybook, real metrics, no negotiation controls, mounted catalog import |
| Commerce domain | `app/actions/offers.ts`, `lib/agent/tools.ts`, `app/api/chat/route.ts`, `lib/catalog-import/*`, `app/actions/catalog-import.ts`, import dialog, relevant tests, additive offer-blocking SQL | Legacy calls fail closed, fixed-price import, server validation, historical orders untouched |
| Integrator | Auth and chat copy, `app/app/page.tsx`, metadata, seller onboarding copy, product dialogs, `lib/copy/en.ts`, `app/actions/products.ts` for ownership/price consistency, `app/api/shopping-list/route.ts` for authoritative buyer/self-trade gates, dashboard integration, documentation and verification | No stale negotiation promise; coherent es-CO labels; import ownership/price consistency; integrated checks |

Integration fixes may touch these same surfaces after their assigned writer
finishes. Previous-wave snapshots are not restored over this implementation.

## UI and business principles

Use near-black, off-white and the existing green accent. Serif titles express
the brand; sans-serif names, prices and controls support reading. Product media
and purchase controls have consistent proportions. A missing photograph is
identified explicitly, without unrelated imagery. One, two and three products
must be deliberately composed; product count alone must not turn the first
product into an oversized horizontal feature.

No fake verification badges, delivery coverage, scarcity, sales lifts or
reference prices. Existing `discount_percentage` metadata does not prove that
checkout applies a discount. Omit that claim until price computation and
promotion eligibility are authoritative.

Merchant BI distinguishes pending collection, funds in guarantee and released
funds. Missing data is unavailable, not a zero. Only `settled` counts as received;
legacy `confirmed` remains in guarantee. Product import must be linked to the
owner's store and must not leave a conflicting explicit payment price behind.

## Research decisions

### Location

Vercel request geolocation is a useful initial approximation, not proof of a
delivery address or service area. User correction and explicit browser location
permission are separate steps. Neither rounding coordinates nor browser
permission is a complete privacy policy.

DANE can normalize administrative geography, but it does not detect a visitor.
A nearest municipality centroid cannot establish containment. The mounted
discovery flow must not require a static directory for an IP city already
provided by the host.

PostGIS is a candidate for indexed store coordinates and service areas once
merchant coordinates exist. Provider selection for address capture needs a
representative Colombian address test and review of storage rights. The
research did not perform that test; AWS, Google or Radar is not declared a
quality winner. Provider prices and MAU-based estimates in preliminary reports
are not adopted as budgets.

### Owner analytics and algorithms

Existing operational tables can count registered roles, stores, published
products and orders by verified status. These counts do not establish how many
distinct people used the product, nor weekly returning users.

Browsing analytics needs versioned event contracts, an explicit consent model,
abuse controls, deduplication, retention and a restricted owner surface. Raw
searches, referrers, tool arguments and chat text may contain personal data;
normalization or regex redaction does not make them anonymous. Start with
allowlisted product/category identifiers and aggregated outcomes.

`domain_events_log` is a deduplication log containing a payload hash, not an
implemented transactional outbox. Reliable publication needs an atomic business
write plus event record, durable retry state and idempotent consumers.
`waitUntil` alone does not provide durable delivery. An HTTP collector is not
adblock-proof or free at arbitrary scale.

Kafka-compatible transport, ClickHouse/Tinybird and stream processing remain
candidates. Adoption should follow measured event volume, retention, delivery
requirements and consumer independence, not an arbitrary number of users.
Do not add recurring LLM transcript processing to count usage.

### Mobile and engineering consistency

Keep the working web surface and share domain use cases behind authenticated
API contracts before adding a native client. Expo is a candidate, subject to a
wallet/authentication prototype. Reown's current React Native documentation
specifies wagmi 2.x; the web declares 3.x. This does not justify downgrading the
web wallet stack.

Vercel explicitly uses `npm ci`; retain that known installation path during the
redesign. Two lockfiles need a separate canonical-tool decision. npm also
documents a release-age policy, so that capability alone does not justify pnpm.
Existing node:test coverage need not be replaced simply to adopt another runner.
Standalone TypeScript verification remains mandatory while Next is configured
to ignore build errors.

References:
- https://docs.reown.com/appkit/react-native/core/installation
- https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age
- https://supabase.com/docs/guides/database/extensions/postgis
- https://shopify.dev/docs/api/web-pixels-api/standard-events

### Chain and payments

The reviewed Solidity source contains neither chat nor buyer counteroffer logic.
Repository deployment metadata is not an independent live-chain verification or
a security audit. Wallet addresses and order references can be linkable even
when names are absent.

The current `LanarkEscrow.release()` permits buyer, seller or arbiter to release
funds. It does not itself require delivery confirmation. This is a protocol
review item, not changed by the UI wave.

x402 conformance requires the scheme, network, assets, signatures and execution
semantics to match, not merely changing a version field or header. A facilitator
token transfer is not automatically a buyer-authorized escrow `deposit()`.
USDm/COPm/other peso tokens are distinct assets; no conversion or off-ramp is
assumed. Oracle feed availability, decimals, heartbeat and executable quote
policy require verification before replacing price conversion.

The checkout path still passes a raw address and updates a profile delivery
address. The existence of an encrypted vault does not establish end-to-end
privacy. Remediation remains a separately scoped payment/privacy change.

## Risks and verification

Verify anonymous discovery and real catalog pages at desktop, 390px and 360px;
measure document overflow, purchase/favorite target size, missing-media states,
location correction, and browser errors. Verify authenticated merchant flows
only with an authorized session; do not claim that type checking exercises them.

Run standalone TypeScript, relevant domain/import tests, the complete test suite
and production build after concurrent writers finish. Record raw evidence in
`PROGRESS.md`. Browser captures of a changing tree are intermediate observations,
not final acceptance.

## Next wave

Priorities after this integration: payment-price consistency across retained
carts, delivery privacy, escrow release authorization, owner analytics with
explicit definitions, then merchant promotions with transactional eligibility.
Promotion line totals must handle odd quantities, integer rounding and stock
caps; a generic `min(list_price, promo_price)` is insufficient for 2x1.
