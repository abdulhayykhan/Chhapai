# Changelog

All notable changes to the Chhapai (چھپائی) project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Project created and maintained by [Abdul Hayy Khan](https://abdulhayykhan.dev).

---

## [Unreleased]

### Added

- Hosted API production architecture with configurable customer web and desktop API URLs.
- Vercel Services pilot configuration for Next.js web plus container API in `bom1`, with same-origin API, health, and Socket.IO rewrites.
- Direct-to-Supabase private staging uploads with database-backed sessions, atomic finalize, and staged-original deletion.
- Protected scheduled maintenance endpoint for Vercel Schedules and desktop job polling fallback with merge, dedupe, backoff, and auto-print protection.
- Private Supabase Storage implementation for uploaded and converted PDFs, with local disk retained only as an explicit development or single-instance fallback.
- A3 and Legal paper-size price multipliers in shared pricing, API settings, database schema, web quote flow, and desktop settings.
- Desktop first-run hosted API configuration, job detail and event timeline loading, password change flow, and token refresh for socket, preview, and QR requests.
- CI workflow for typechecks, unit tests, builds, and Playwright customer flow.
- MIT `LICENSE` file and SHA-256 checksum generation for Windows release artifacts.

### Changed

- Storage driver env var renamed to `CHHAPAI_STORAGE_DRIVER` because plain `STORAGE_DRIVER` is read by Buildah and breaks Vercel container builds. The legacy name is still accepted outside container builds.
- Production documentation now treats the hosted API as the supported path and the embedded desktop API as a local fallback.
- Vercel production web builds use same-origin `/api/v1` by default. `NEXT_PUBLIC_API_URL` is only for separately hosted web deployments.
- Release workflow now runs verification before packaging and creates a GitHub Release only for pushed version tags.
- Daily reports use Asia/Karachi day boundaries and exclude rejected, cancelled, and expired jobs from unpaid revenue.
- Page ranges accept `5-5` and reject non-decimal forms.

### Security

- Removed bundled and default database, JWT, and admin credentials. `DATABASE_URL`, a strong `JWT_ACCESS_SECRET`, and explicit seed admin credentials are now required where applicable.
- The desktop embedded fallback no longer writes secrets to a generated `.env` file. It can generate a per-install JWT secret and store it encrypted with Electron `safeStorage`.
- Replaced wildcard CORS with an explicit origin allowlist, added a hard 50 MB upload limit, and scoped restrictive throttles to login, upload, and job creation routes.
- Hardened Electron web security, sandboxing, IPC validation, API fetch origin restrictions, store key allowlisting, print parameter validation, and external URL handling.
- Upgraded supported dependencies, including Next.js 15.5, React 19, NestJS 11.2, Prisma 6.19, Electron 42.11, Vite 7.3, Vitest 4.1, Multer 2, Sharp 0.35, and Zod 4. Production and full dependency audits report zero known vulnerabilities at the time of this local verification.
- Hardened document conversion with bounded queues, subprocess timeouts, isolated LibreOffice profile settings, image pixel limits, and Office archive sanity checks.
- Made job state transitions atomic, enforced upload expiry, retained failed job files for retry, and restricted settings and price overrides to owners.
- Chhapai remains pilot-stage and is not production-ready until exposed credentials are rotated, old releases and Git history are cleaned, hosted services are provisioned and deployed, and a real shop pilot passes.

## [1.0.0] - 2026-11-21

### Initial Stable Release

Chhapai is an open-source, self-service walk-in printing system purpose-built for retail print shops in Pakistan. This initial stable release provides an end-to-end workflow connecting walk-in mobile customers to shop counter printers without USB drives, Bluetooth pairing, or manual file handling.

### Added

#### Customer Web Portal (`apps/web`)

- Mobile-optimized walk-in customer portal deployed on Vercel (`https://chhapai-web.vercel.app`).
- Zero-friction QR scan entry point routing customers directly to shop-specific landing pages (`/s/:slug`).
- Multi-format file uploader supporting `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.jpg`, and `.png` with client-side validation up to 50 MB.
- Real-time instant quote calculator powered by integer paisa arithmetic (`Math.ceil(printedPages * unitRatePaisa / 100)`).
- Urdu (Roman Urdu) interface tailored for local walk-in customers.
- 4-digit human-readable token generation with 1-click clipboard copy and live order status tracker (`/j/:token`).
- WhatsApp direct support link and automated order summary.

#### Desktop Counter Application (`apps/desktop`)

- Standalone Electron 31 Windows application with NSIS installer (`Chhapai Setup 1.0.0.exe`).
- Embedded All-in-One Backend Architecture: Bundled complete NestJS backend API, native Windows Prisma query engine DLL, and production dependencies directly inside the Windows distribution (`resources/api`).
- Zero-Configuration Background Server: Automatically spawns the embedded backend API on port 3001 using Electron's internal Node engine (`ELECTRON_RUN_AS_NODE: 1`), eliminating any requirement for Node.js, Git, or terminal execution on the shop counter PC.
- Silent background printing engine integrating standalone SumatraPDF executable via `pdf-to-printer`.
- Realtime print queue dashboard categorized into Pending, In Progress, Printed, and Cancelled tabs.
- Auto-print toggle for hands-free processing of incoming approved print jobs.
- Printer routing configuration allowing separate default printers for Black & White (B/W) and Color documents.
- Audio chimes notifying operators when new customer jobs arrive at the counter.
- Manual price and page-range override capabilities for custom operator workflows.
- Daily reporting module with revenue metrics, page volume counters, and CSV export.
- Offline and startup backlog sync pulling pending jobs from server upon counter launch.
- Counter QR Code Poster generator with 1-click PNG/SVG download and direct A4 poster printing.

#### Backend REST API & Realtime Gateway (`apps/api`)

- NestJS 10 backend running with TypeScript strict mode.
- PostgreSQL persistence managed via Prisma ORM 5 with connection pooling.
- Dual JWT authentication architecture (15-minute access token, 7-day sliding refresh token in HTTP-only cookies).
- Brute-force security mitigation with exponential delays and automatic 15-minute account lockout after 5 consecutive failed attempts.
- WebSocket gateway (`/admin` namespace) broadcasting job events and status updates to counter apps.
- Atomic row-level job claiming preventing duplicate print attempts across concurrent operator terminals.
- Background cron worker executing automated retention cleanup of completed and failed print files after 24 hours.
- Headless LibreOffice and Sharp conversion pipeline converting uploaded Office documents and images into standardized A4 PDF files.

#### Shared Core Engine (`packages/shared`)

- Deterministic paisa arithmetic library eliminating floating-point rounding errors across quote generation and counter billing.
- Unified Zod schemas validating upload metadata, print options, page ranges, and authentication payloads.
- Finite state-machine transitions enforcing print job progression (`UPLOADED` -> `PENDING_REVIEW` -> `APPROVED` -> `PRINTING` -> `COMPLETED` / `FAILED` / `CANCELLED`).
- Standardized Roman Urdu i18n dictionary.

#### Testing & Quality Assurance

- Complete QA pyramid with 70 automated tests covering unit, integration, and E2E requirements.
- 28 unit tests in `packages/shared` validating paisa math, page-range parser, and Zod schemas.
- 27 integration tests in `apps/api` validating auth lockout, rate limits, atomic claiming, and file lifecycle.
- 14 automated tests in `apps/desktop` verifying queue filters, audio triggers, report aggregations, and printer settings.
- Mobile viewport Playwright E2E suite verifying customer flow from QR scan landing to token generation.

#### Deployment & Infrastructure

- Multi-container Docker Compose configuration with Caddy automatic TLS reverse proxy.
- Supabase cloud PostgreSQL database integration.
- Automated nightly PostgreSQL database backup script with 7-day rolling retention.
- GitHub Actions CI/CD workflow building and publishing Windows NSIS installers.

### Fixed

- Fixed counter login "Failed to fetch" error by synchronizing default API port across all desktop components to 3001 and embedding the NestJS API directly into the standalone Windows installer.
- Fixed database pooler connection configuration for cloud PostgreSQL instances.
- Resolved race conditions in multi-terminal print job claiming with conditional SQL updates.
- Fixed duplicate changelog links in GitHub Release by disabling automated notes generation in `.github/workflows/release.yml`.
