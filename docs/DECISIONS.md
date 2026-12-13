# Architecture & Design Decisions

This document records all architectural decisions, especially where requirements are clarified or adjusted from the original spec.

---

## Decision 001: Language Simplification to Roman Urdu

- **Date:** 2026-11-20
- **Context:** The original PRD specified dual English + Urdu script (`ur.json`) with RTL layout toggles and specialized Arabic typography (`Noto Naskh Arabic`).
- **Decision:** As requested by the project owner, user-facing text will be in **Roman Urdu** (`ur-roman.json`) with standard Left-to-Right (LTR) layout.
- **Rationale:**
  1. Roman Urdu is the primary medium for informal text communication in Pakistan (WhatsApp, SMS).
  2. Eliminates bidirectional (RTL) layout switching bugs and font-rendering quirks.
  3. Single-language interface simplifies the user journey (no language switcher required for walk-in mobile customers).
  4. Keeps technical loan words ("Print", "Tokens", "Copies", "Color", "Double-Sided") natural and unambiguous.
  5. Text remains organized in an i18n dictionary so additional languages can be introduced in future without code refactoring.

---

## Decision 002: Monorepo Structure & Package Management

- **Date:** 2026-11-20
- **Decision:** Use `pnpm` workspaces with TypeScript 5 strict mode.
- **Structure:**
  - `packages/shared`: Shared enums, types, Zod schemas, `calcQuote`, `parsePageRange`, and i18n keys.
  - `apps/api`: NestJS 11 + Prisma 6 + PostgreSQL backend.
  - `apps/web`: Next.js 15 App Router + Tailwind CSS customer portal.
  - `apps/desktop`: Electron + React (Vite) + `pdf-to-printer` counter app.

---

## Decision 003: Integer Paisa Math for Quotes and Pricing

- **Date:** 2026-11-20
- **Context:** Floating-point math (`0.1 + 0.2`) causes rounding discrepancies in invoices and reports.
- **Decision:** All price calculations in `packages/shared/pricing.ts` use integer paisa arithmetic (`Math.round(rate * 100)`), converting to whole rupees via `Math.ceil(printedPages * unitRatePaisa / 100)`.
- **Rationale:** Guarantees 100% deterministic quote calculation across API, Web, and Desktop apps.

---

## Decision 004: Atomic Row-Level Job Claiming

- **Date:** 2026-11-20
- **Context:** Multiple operator terminals or worker threads could attempt to print the same `APPROVED` job concurrently, causing duplicate prints and wasted paper.
- **Decision:** In `apps/api/src/admin/admin.service.ts`, `claimJob` uses an atomic row-level update with `WHERE id = :id AND status = 'APPROVED'`, returning HTTP 409 `INVALID_STATE_TRANSITION` if already claimed.
- **Rationale:** Prevents race conditions with zero external distributed locking dependencies.

---

## Decision 005: Outbound-Only Desktop Counter Architecture

- **Date:** 2026-11-20
- **Context:** Print shops in Pakistan typically use dynamic broadband IPs (PTCL, Nayatel, StormFiber) behind Carrier-Grade NAT (CGNAT), making inbound port forwarding impossible or fragile.
- **Decision:** The Electron counter application operates strictly via outbound HTTPS (`POST`/`GET`) and WebSocket (`/admin` namespace with reconnection backoff).
- **Rationale:** Works seamlessly behind any router, mobile hotspot, or firewall without requiring static IPs or port forwarding.

---

## Decision 006: SumatraPDF Silent Printing Engine Integration

- **Date:** 2026-11-21
- **Context:** Windows spooler APIs from Node.js can be brittle across diverse printer drivers.
- **Decision:** Use `pdf-to-printer` wrapping the lightweight, standalone SumatraPDF executable, with `asarUnpack: ["node_modules/pdf-to-printer/**"]` in electron-builder.
- **Rationale:** SumatraPDF reliably handles simplex/duplexlong, monochrome, page ranges, and silent spooling across HP, Canon, Epson, and virtual printers.

---

## Decision 007: Headless LibreOffice in Multi-Stage Docker

- **Date:** 2026-11-21
- **Context:** Customers upload `.docx`, `.xlsx`, `.pptx`, `.jpg`, and `.png` files that must be converted to standard A4 PDF for page counting and printing.
- **Decision:** In `docker/Dockerfile.api`, install Debian `libreoffice-writer`, `libreoffice-calc`, and `libreoffice-impress`, running under a non-privileged `chhapai` user with timeout and macro execution disabled.
- **Rationale:** Complies with PRD Section 12 security requirements while providing high-fidelity conversion.

---

## Decision 008: Comprehensive Quality Assurance & Verification Architecture

- **Date:** 2026-11-21
- **Context:** PRD Section 16 defines strict acceptance criteria and definition of done spanning unit, integration, mobile E2E, and operational workflows.
- **Decision:** Established an automated QA pyramid:
  1. `packages/shared`: 28 unit tests covering Zod schemas, integer paisa arithmetic, page-range parsing, and state-machine transitions.
  2. `apps/api`: service and security tests verifying auth, lockout, rate limiting, atomic transitions, storage, conversion, and retention cron. Several tests use mocks.
  3. `apps/desktop`: tests verifying queue behavior, Electron validation, price overrides, CSV exports, SumatraPDF worker options mapping, printer routing, and startup backlog sync.
  4. `apps/web`: Playwright mobile viewport E2E test executing the customer flow from QR scan landing to token generation and realtime status updates.
- **Rationale:** Reduces regressions, while real database, hosted deployment, Windows printer, and shop pilot verification remain separate release gates.

---

## Decision 009: Zero-Click Embedded Desktop Auto-Start & 100% Free Cloud Architecture

> Superseded as the production architecture by Decision 011. The embedded API remains a local fallback only.

- **Date:** 2026-11-21
- **Context:** Free cloud hosting platforms (such as Render) enforce a 15-minute inactivity spin-down, causing 40-50 second cold starts and frequent WebSocket dropouts for walk-in print shop customers. Requiring a shopkeeper to manually run local servers or terminal commands every morning introduces friction and operational risk. Furthermore, small retail print shops in Pakistan operate on slim margins and cannot justify monthly VPS hosting fees.
- **Decision:**
  1. **All-in-One Standalone Desktop Installer:** Packaging is orchestrated via `scripts/bundle-api.mjs` and `electron-builder`:
     - Uses `pnpm --filter @chhapai/api --prod deploy` to stage a clean production bundle of the NestJS API into `apps/desktop/resources/api`.
     - Detects and injects the native Windows Prisma query engine (`query_engine-windows.dll.node`) and `@prisma/client` runtime from the monorepo pnpm store into the staged bundle.
     - Temporarily renames `node_modules` to `api_modules` during packaging so `electron-builder` exclusion rules do not discard production dependencies.
     - Maps `extraResources: [{ "from": "resources/api", "to": "api" }]` into the final 179 MB `Chhapai Setup 1.0.0.exe` installer.
  2. **Zero-Prerequisite Runtime Execution:** In `apps/desktop/src/main/serverManager.ts`, when running in a packaged environment (`app.isPackaged`):
     - Restores `api_modules` or sets `NODE_PATH` pointing to the packaged dependencies.
     - Spawns the embedded API at `process.resourcesPath/api/dist/main.js` using Electron's internal Node runtime (`process.execPath` with `ELECTRON_RUN_AS_NODE: "1"`).
     - The shopkeeper's Windows 10/11 counter PC does **not** need Node.js, Git, or terminal access installed.
  3. **Cloud-Managed Supabase Database (`ap-south-1`):** The embedded API connects directly to Supabase cloud PostgreSQL using standard IPv4 connection pooling, ensuring customer uploads and order states persist reliably in the cloud.
  4. **Public Customer Portal on Vercel:** The mobile customer web app (`apps/web`) is deployed directly to Vercel (`https://chhapai-web.vercel.app`), delivering 24/7 global availability, edge speed, and zero cold starts at $0 cost.
  5. **Clean Process Lifecycle:** When the desktop app is minimized, it retreats to the Windows system tray while keeping the embedded API and print queue running. When the user exits the application, all spawned child processes terminate cleanly.
- **Rationale:** Delivers a 100% free, zero-maintenance, zero-config operational model for the shopkeeper, single installer, zero terminal windows, no monthly server bills, and instant responses for walk-in customers.

---

## Decision 010: Required Secrets and Explicit Security Configuration

- **Date:** 2026-12-12
- **Decision:** The API and embedded desktop server must fail clearly when `DATABASE_URL` is missing. `JWT_ACCESS_SECRET` must be a unique random value of at least 32 characters, supplied through the environment or generated per desktop install and stored encrypted with Electron `safeStorage`. Seed admin credentials must be supplied explicitly and meet the strong password rule. CORS uses an explicit origin allowlist and rejects wildcard origins. Uploads have a hard 50 MB limit before full in-memory loading, and restrictive throttles apply only to login, upload, and job creation routes.
- **Rationale:** Known defaults and bundled credentials would allow account or database compromise. Failing at startup is safer than silently falling back to a public value.
- **Remaining blockers:** Any previously exposed database credential still requires rotation, Git history cleanup, and old release replacement.


---

## Decision 011: Hosted API and Private Object Storage as the Production Path

- **Date:** 2026-12-12
- **Context:** A customer phone cannot reach an API that only listens on the shop PC, and PDFs stored on one API machine disk do not work reliably for hosted, multi-terminal, or multi-shop deployments. Decision 009 is therefore superseded as the production architecture.
- **Decision:**
  1. The production NestJS API runs on a public HTTPS host or Docker VPS.
  2. The customer portal uses `NEXT_PUBLIC_API_URL` to reach the hosted API.
  3. The Windows desktop app is configured with the hosted API URL and communicates outbound over HTTPS and Socket.IO.
  4. Uploaded and converted PDFs are stored in a private Supabase Storage bucket. Only the API server holds the service role key.
  5. Local disk storage is an explicit development fallback. Production local storage requires a deliberate opt-in and a persistent volume, and is suitable only for a single API instance.
  6. The embedded desktop API remains a local or single-PC fallback requiring `DATABASE_URL`. It is not claimed as a complete public production topology.
  7. Docker and Caddy remain a supported hosted deployment.
- **Rationale:** This gives customer phones a reliable route, keeps server secrets off shop PCs, supports multiple counter terminals, and makes file retention and recovery explicit.
- **Remaining external blockers:** Credential rotation, Git history purge, old installer withdrawal, Supabase bucket and hosting provisioning, domain configuration, deployment, and a real Windows printer pilot.


---

## Decision 012: Vercel Services Pilot With Direct Staging Uploads

- **Date:** 2026-12-13
- **Context:** Vercel Hobby request bodies are capped at 4.5 MB, containers scale to zero and autoscale, Socket.IO events may land on another instance, and Hobby schedules run at most every 15 minutes with jitter. Chhapai still needs LibreOffice, uploads up to 50 MB, and a public API for the Windows counter app.
- **Decision:**
  1. One Vercel project runs the Next.js web service and the NestJS container API through Vercel Services in `bom1`, with same-origin rewrites for `/api/*`, `/health`, and `/socket.io/*`.
  2. Customer originals upload directly to a private `chhapai-staging` bucket through a one-object signed URL. A database-backed pending-upload session binds the generated staging key to one shop, expires after 30 minutes, and is claimed atomically at finalize. The API validates actual bytes, converts, stores the PDF in `chhapai-documents`, and deletes the staged original.
  3. Multipart upload remains for local or non-Supabase storage mode. Web uses direct upload when the API reports it is supported and falls back only when the API returns multipart mode.
  4. Maintenance runs through `POST /api/v1/internal/maintenance`, protected by a constant-time `CRON_SECRET` bearer check and a Postgres advisory lock. Internal Nest cron stays available for always-on hosts and is disabled on Vercel.
  5. Desktop polling every 4 seconds merges with Socket.IO updates. Atomic job claiming remains the final protection against double printing.
- **Rationale:** This keeps large originals off Vercel, preserves the hosted API security model, and makes queue delivery correct even when realtime events are missed.
- **Remaining blockers:** Services and Schedules are beta. Hobby quota, cold-start, image-size, region, schedule-delivery, and large PDF download behavior must be verified on a preview deployment. Credential rotation, Git history cleanup, old installer withdrawal, staging bucket creation, migration, provisioning, and a real printer pilot also remain.
