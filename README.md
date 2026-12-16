# CalmRoute · 槐序行澜

> Make room for the trip. · 让每一程，都留有余地。

**Live App:** https://calmroute.charliewang.hk

CalmRoute is a zero-login, trilingual (`简体中文` / `繁體中文` / `English`) responsive travel itinerary workbench and offline-ready PWA built for **Merry Shipmas**. Paste any messy trip plan—or start with a one-sentence idea or city demo—and CalmRoute catches real schedule pitfalls, traces real road routes on an interactive editorial map, and verifies every optimization against hard time, opening-hour, meal-window, and fixed-booking guardrails.

## Key Features

- **Real Itinerary Health Check (Comfort Score v2)**: Detects overlapping stops, insufficient transit buffers, venue closures, backtracking detours, meal gaps, and overloaded days using shared deterministic rules plus real Tencent Maps road travel times.
- **Interactive Editorial Journal Map**: Lazy-loaded Leaflet + Esri `World_Topo_Map` with warm editorial styling, sub-meter `GCJ-02 → WGS-84` coordinate alignment, real curved road polylines, before/after route overlay comparison, and coordinate-free SVG fallback for offline PWA and public shares.
- **Verified Hybrid AI + Deterministic Optimization**: Honors fixed anchors (trains, flights, locked bookings) and natural-language preferences (e.g., *avoid early starts*, *leave afternoon rest time*), streams live optimization stages over SSE, and shows a transparent **Calm Proof** comparison with per-change checkboxes, pre-accept backup warnings, a 30s countdown undo toast, and persistent revision-guarded undo in the Backup panel.
- **Offline On-Trip Mode & Public Guide Sharing**: Works offline via Workbox PWA + IndexedDB with one-tap *"Running 30 min late"* local recalculation and read-only `/s/:token` sharing with one-click fork.

## Repository Structure

```text
packages/
  shared/   # Shared domain types, Comfort Score v2 evaluator, and schedule guardrails
  server/   # NestJS + Prisma + PostgreSQL API, deterministic solver, CharlieAPI SSE, Tencent Maps
  web/      # React 18 + Vite 6 + Tailwind v4 + Workbox PWA + Leaflet journal map
deploy/     # Docker Compose stack & Caddy reverse proxy (HTTPS, CSP, share-token redaction)
```

## Local Development

```bash
pnpm install
pnpm db:generate
pnpm test
pnpm build
```

Built during **Merry Shipmas (Dec 2026)**.
