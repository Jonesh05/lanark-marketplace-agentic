# Worker UI Overhaul Progress
Last visited: 2026-10-17T00:43:00Z
- [x] Remove all forbidden buzzwords ("Rappi descentralizado", "Comercio Autónomo", "Vitrina", "Bodega", "Superficie", "primer marketplace agéntico LATAM", etc.) across owned files
- [x] Standardize navigation labels: "Marketplace" (not "Vitrina"), "Chat" (not "Superficie"), "Dashboard", "Wallet", "Profile"
- [x] Implement strict role-locking in UI: client role NEVER sees "Registrar mi tienda", "Conviértete en vendedor", or /profile/seller links
- [x] Strict client redirect on /profile/seller: clients navigating to /profile/seller redirected to /profile
- [x] Redesign app/page.tsx with SpaceX / Tesla Roadster architectural restraint (clean e-commerce marketplace feed & brand mark)
- [x] Move 3D Monolith from / to components/dashboard/ (client & shopkeeper dashboards)
- [x] Verify with npx tsc --noEmit (0 errors) and npm test (141 tests pass)
