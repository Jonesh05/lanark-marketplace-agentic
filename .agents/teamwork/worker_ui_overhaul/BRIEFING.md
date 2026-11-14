# BRIEFING — 2026-10-17T00:43:00Z

## Mission
Complete UI Overhaul of LANARK frontend: eliminate buzzwords/analogies, enforce strict client/shopkeeper role locking, and redesign with SpaceX/Tesla Roadster minimalism and luxury e-commerce clarity.

## 🔒 My Identity
- Archetype: worker
- Roles: implementer, qa, specialist
- Working directory: /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul
- Original parent: cb393fc7-1e92-4b86-841c-a5761a3d39a6
- Milestone: UI Overhaul & Role Separation

## 🔒 Key Constraints
- Strict file isolation: edit ONLY owned files (app/page.tsx, components/site-header.tsx, app/profile/page.tsx, app/profile/seller/page.tsx, components/dashboard/client.tsx, components/dashboard/shopkeeper.tsx, components/dashboard/bi-copilot.tsx, app/app/page.tsx).
- Zero buzzwords: remove "Rappi descentralizado", "Comercio Autónomo", "primer marketplace agéntico LATAM", "Cross LANARK", "Bodega", "Activar bodega en 3 minutos", "Vitrina", "Superficie" / "Surface AI".
- Clean labels: "Marketplace" (not "Vitrina"), "Chat" (not "Superficie"), "Dashboard", "Wallet", "Profile".
- 100% strict role separation: client role must NEVER see seller onboarding CTAs ("Registrar mi tienda", "Conviértete en vendedor", "Activar bodega", or /profile/seller links).
- SpaceX / Tesla Roadster restraint: stark black/white contrast, crisp telemetry specs, clean product feeds, zero cheesy AI marketing walls.
- Move 3D Monolith from / to /dashboard.
- Zero any, zero @ts-ignore, zero @ts-expect-error.
- npx tsc --noEmit: 0 errors.
- npm test: all tests pass.

## Current Parent
- Conversation ID: cb393fc7-1e92-4b86-841c-a5761a3d39a6
- Updated: 2026-10-17T00:43:00Z

## Task Summary
- **What to build**: Complete UI overhaul across landing, navigation, profiles, and dashboards.
- **Success criteria**: Clean e-commerce design, 0 buzzwords, strict client vs shopkeeper separation, 0 tsc errors, all tests pass.
- **Interface contracts**: lib/celo.ts, lib/auth.ts, lib/pricing.ts
- **Code layout**: Next.js App Router (app/, components/)

## Key Decisions Made
- Removed LanarkMonolith3D from app/page.tsx, placed in components/dashboard/client.tsx and components/dashboard/shopkeeper.tsx.
- Rewrote hero on app/page.tsx with stark obsidian contrast, SpaceX/Tesla Roadster telemetry card, and verified store/product catalog feeds.
- Renamed "Vitrina" -> "Marketplace" and "Superficie AI" -> "Chat" across components/site-header.tsx and throughout dashboards.
- Enforced strict role-locking: client role and unauthenticated visitors cannot see any seller onboarding links, buttons, or banners; client visiting /profile/seller is redirected to /profile.
- On /profile/page.tsx, added client-specific order history and shopping navigation.

## Artifact Index
- /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul/DISPATCH.md — Dispatch instructions
- /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul/BRIEFING.md — Working memory
- /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul/progress.md — Progress tracker
- /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul/handoff.md — Final handoff

## Change Tracker
- **Files modified**:
  - `components/site-header.tsx`: Replaced "Vitrina" -> "Marketplace", "Superficie AI" -> "Chat", removed seller onboarding CTA from visitor header and client dropdown menu.
  - `app/page.tsx`: Redesigned with SpaceX / Tesla Roadster minimalism, telemetry card, removed 3D monolith, removed merchant marketing banner and seller links, replaced Vitrina/Bodega/Rappi terms.
  - `app/profile/seller/page.tsx`: Added client role redirect to /profile; removed Rappi, Vitrina, Bodega from titles, labels, options and buttons.
  - `components/dashboard/bi-copilot.tsx`: Replaced "unidades en bodega" with "unidades en inventario".
  - `components/dashboard/client.tsx`: Embedded LanarkMonolith3D; replaced /chat link with /app and clean labels.
  - `components/dashboard/shopkeeper.tsx`: Embedded LanarkMonolith3D; added Chat BI navigation button.
  - `app/profile/page.tsx`: Added client order history and shopping actions; guaranteed 0 seller links for client.
  - `app/app/page.tsx`: Cleaned component naming.
- **Build status**: Pass (`npx tsc --noEmit` code 0)
- **Pending issues**: None

## Quality Status
- **Build/test result**: Pass (141/141 tests pass)
- **Lint status**: 0 any, 0 @ts-ignore, 0 @ts-expect-error
- **Tests added/modified**: All existing 141 tests pass

## Loaded Skills
- None
