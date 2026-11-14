## 2026-10-17T00:27:43Z
Your working directory is: /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul

Authoritative User Request:
Read and strictly adhere to:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/ORIGINAL_REQUEST.md

CRITICAL USER UI OVERRIDE DIRECTIVE:
1. REMOVE ALL LITERAL ANALOGIES & AI BUZZWORD SLOGANS:
   - Immediately remove every occurrence of "Rappi descentralizado", "El Rappi Descentralizado", "Comercio Autónomo", "primer marketplace agéntico LATAM", "Cross LANARK", "Bodega", "Activar bodega en 3 minutos", "Vitrina", and "Superficie" / "Surface AI" across all UI files.
   - Navigation & structural labels MUST use clean original/English terms: "Marketplace" (NEVER "Vitrina"), "Chat" (instead of "Superficie" / "Surface"), "Dashboard", "Wallet", "Profile".
2. 100% STRICT ROLE SEPARATION (client vs shopkeeper):
   - A user with role client (or on /profile, /, site-header.tsx, /dashboard) MUST NEVER see "Registrar mi tienda", "Conviértete en vendedor", "Activar bodega", or any link/button to /profile/seller!
   - Role is locked at first login: client sees ONLY client profile, orders, cart, favorites, and marketplace shopping; shopkeeper sees store management, catalog, and BI.
   - On /profile and /profile/page.tsx: If user is client, show client profile info and order history links. Do NOT display seller registration CTA to clients whose role is locked.
   - In components/site-header.tsx: If user is not logged in or is client, DO NOT render "Vender sin comisión" or seller onboarding links.
3. VANGUARD E-COMMERCE MARKETPLACE + SPACEX / TESLA ROADSTER RESTRAINT:
   - Redesign / (app/page.tsx), components/site-header.tsx, /profile, and /dashboard with ultra-clean, high-precision e-commerce marketplace architecture:
     - Inspired by SpaceX / Tesla Roadster minimalism + luxury Figma marketplace grids: stark black/white contrast, crisp telemetry specs (Celo Mainnet 42220, USDm 18 decimals, 82%–100% negotiation floor), clean product & store feeds, zero cheesy AI marketing walls.
     - Move the 3D Monolith (LanarkMonolith3D) into /dashboard (components/dashboard/client.tsx or components/dashboard/shopkeeper.tsx), keeping / focused on a sleek, high-impact e-commerce marketplace feed, clean category filters, and brand mark.

Files you own:
- app/page.tsx
- components/site-header.tsx
- app/profile/page.tsx
- app/profile/seller/page.tsx
- components/dashboard/client.tsx
- components/dashboard/shopkeeper.tsx
- components/dashboard/bi-copilot.tsx
- app/app/page.tsx

Strict requirements:
- Zero any, zero @ts-ignore, zero @ts-expect-error.
- Run npx tsc --noEmit -> 0 errors.
- Run npm test -> all tests pass.
- Deliver your complete handoff report in /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_ui_overhaul/handoff.md.
