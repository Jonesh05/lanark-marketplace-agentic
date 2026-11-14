## 2026-10-16T23:18:05Z

Your working directory is: /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m4_ui_bi_brand

Authoritative User Request:
Read and strictly adhere to:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/ORIGINAL_REQUEST.md

Project Specification:
Read:
/home/jonesh/project-web/lanark-marketplace/PROJECT.md
Survey analysis:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_ui_notify/analysis.md

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Your write boundaries (Exclusively owned files):
- components/lanark-logo.tsx
- components/lanark-monolith-3d.tsx
- components/site-header.tsx
- app/page.tsx
- app/app/page.tsx
- app/profile/seller/page.tsx
- components/dashboard/shopkeeper.tsx
- components/dashboard/client.tsx
- components/state-board.tsx
- components/dashboard/bi-copilot.tsx
- lib/agent/tools.ts
- app/api/chat/route.ts

Core Tasks:
1. Official LANARK Monogram Branding & Zero-Lag 3D Graphics:
   - Official mark is at /public/lanark-logo.png (monolithic white #F5F5F5 triangular/L-A monogram on deep obsidian #0A0A0C).
   - Implement components/lanark-logo.tsx (inline SVG vector reproduction matching geometry) and components/lanark-monolith-3d.tsx (hardware-accelerated CSS 3D perspective transforms, isometric layered depth, specular light sweeps, translate3d/rotate3d hover micro-interactions, NO Three.js or WebGL bloat).
   - Integrate across components/site-header.tsx, app/page.tsx, app/app/page.tsx, and app/profile/seller/page.tsx.
2. High-FOMO "Rappi Descentralizado" UI Evolution:
   - Position storefront & onboarding around high-FOMO agentic commerce: live on-chain settlement pulse, autonomous AI negotiation badges (82%-100% band), instant Celo USDm/COPm escrow protection, zero-commission merchant FOMO.
   - Upgrade Landing (/), Workspace (/app), and Header (components/site-header.tsx).
3. Instant Shopkeeper Onboarding:
   - Replace the static dummy skeleton in app/profile/seller/page.tsx with a high-conversion 3-step instant bodega onboarding form (Store info & slug, catalog & pricing with >= 82% floor, Celo payout address).
4. Senior Business Intelligence AI Agent & Dashboard Module:
   - Implement the 5 specialized Zod-validated BI tools in lib/agent/tools.ts: getStorePerformance, analyzeMargins, getStockVelocity, getPricingBandAdvice, getSettlementConversionMetrics.
   - Update app/api/chat/route.ts system prompt with financial intelligence capabilities.
   - Implement interactive BI Copilot dashboard component in components/dashboard/bi-copilot.tsx and embed in components/dashboard/shopkeeper.tsx.
5. Annihilate BUG-1 in UI components:
   - In components/state-board.tsx, check deposit_tx_hash ?? tx_hash and map status labels properly (awaiting_settlement -> "Por pagar", escrowed -> "En garantía", settled -> "Pagada"). Eliminate " · sin tx" and "EN LIQUIDACIÓN".
   - In components/dashboard/client.tsx and components/dashboard/shopkeeper.tsx, eliminate "sin tx" and "pago en curso".
6. Cleanse all any usages across all owned files.
7. Verification:
   - Run npx tsc --noEmit -> ensure 0 errors.
   - Run npm test -> ensure all tests pass (including test/bi.test.mjs).
8. Write full handoff report to /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m4_ui_bi_brand/handoff.md.
