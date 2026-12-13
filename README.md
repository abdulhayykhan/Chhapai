# Chhapai (چھپائی)

**Self-Service Walk-In Printing Platform for Retail Print Shops in Pakistan.**  
Architected and developed by [Abdul Hayy Khan](https://abdulhayykhan.dev).

---

[![Live Web Application](https://img.shields.io/badge/Customer_Portal-chhapai--web.vercel.app-1D4ED8?style=for-the-badge&logo=vercel&logoColor=white)](https://chhapai-web.vercel.app)
[![Windows Installer](https://img.shields.io/badge/Windows_Desktop_Installer-v1.0.0_Release-0284C7?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/abdulhayykhan/Chhapai/releases/tag/v1.0.0)
[![Automated Verification](https://img.shields.io/badge/Automated_Tests-Vitest_And_Playwright-16A34A?style=for-the-badge)](https://github.com/abdulhayykhan/Chhapai/actions)
[![License](https://img.shields.io/badge/License-MIT-0F172A?style=for-the-badge)](LICENSE)
[![Author](https://img.shields.io/badge/Developer-Abdul_Hayy_Khan-4338CA?style=for-the-badge)](https://abdulhayykhan.dev)

[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-15.5-000000?style=flat-square&logo=next.js&logoColor=white)](https://nextjs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11.2-E0234E?style=flat-square&logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Electron](https://img.shields.io/badge/Electron-42.11-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Supabase](https://img.shields.io/badge/Supabase-ap--south--1-3ECF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com/)
[![Prisma ORM](https://img.shields.io/badge/Prisma-6.19-2D3748?style=flat-square&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.8-010101?style=flat-square&logo=socket.io&logoColor=white)](https://socket.io/)
[![pnpm](https://img.shields.io/badge/pnpm-Workspaces-F69220?style=flat-square&logo=pnpm&logoColor=white)](https://pnpm.io/)

---

### Quick Navigation

- [1. Executive Summary](#1-executive-summary)
- [2. Problem Statement in the Pakistani Context](#2-problem-statement-in-the-pakistani-context)
- [3. System Architecture & Topology](#3-system-architecture--topology)
- [4. Complete Technology Stack Matrix](#4-complete-technology-stack-matrix)
- [5. Deep Component Breakdown](#5-deep-component-breakdown)
  - [Shared Core Package (`packages/shared`)](#51-shared-core-package-packagesshared)
  - [Customer Mobile Portal (`apps/web`)](#52-customer-mobile-portal-appsweb)
  - [Administrative Backend Service (`apps/api`)](#53-administrative-backend-service-appsapi)
  - [Counter Terminal Desktop Application (`apps/desktop`)](#54-counter-terminal-desktop-application-appsdesktop)
  - [Hardware Silent Spooler Engine (`SumatraPDF`)](#55-hardware-silent-spooler-engine-sumatrapdf)
- [6. Hosted Operational Model](#6-hosted-operational-model)
- [7. Monorepo Organization](#7-monorepo-organization)
- [8. Automated Testing](#8-automated-testing)
- [9. Setup & Development Guide](#9-setup--development-guide)
- [10. Packaging & Windows Release Workflow](#10-packaging--windows-release-workflow)
- [11. Architectural Decision Records (ADRs)](#11-architectural-decision-records-adrs)
- [12. Security & Data Protection](#12-security--data-protection)
- [13. Author & Credits](#13-author--credits)
- [14. License](#14-license)

---

## 1. Executive Summary

Chhapai is an open-source, walk-in printing platform engineered to modernize and streamline the retail print shop ecosystem in Pakistan. Traditional photocopying and computer printing shops across Pakistani commercial markets and university campuses suffer from severe operational friction: customers crowd counter desks, hand over virus-infected USB drives, or send sensitive personal documents over unencrypted consumer messaging apps like WhatsApp.

Chhapai replaces this manual chaos with a friction-free, zero-install customer experience and a deterministic, silent print engine for shopkeepers:

1. Customer Mobile Experience: Customers scan a counter QR code, upload documents directly from their mobile browser, configure page selections and color options, inspect an exact quote calculated in Pakistani Rupees (PKR), and receive an automated short token (such as `#042`).
2. Shopkeeper Desktop Terminal: An Electron-based desktop application monitors the queue via persistent real-time WebSockets. When a customer submits a job, the counter terminal sounds an audible chime, brings the preview forward, and upon verification, silently dispatches the job directly to the designated physical printer using an embedded SumatraPDF binary without invoking Windows print dialogs.
3. Hosted Operational Model: The customer portal and desktop counter app both connect to a hosted NestJS API over HTTPS. PostgreSQL stores shop and job data, and uploaded PDFs are stored in a private Supabase Storage bucket accessed only by the API server.

> [!NOTE]
> Chhapai is pilot-stage software. The supported production path is a hosted API with private object storage. Do not treat a deployment as production-ready until exposed credentials are rotated, old releases and Git history are cleaned, the hosted services are provisioned, and a real Windows printer pilot passes.

---

## 2. Problem Statement in the Pakistani Context

### 2.1 The Traditional Retail Print Shop Workflow

Retail print shops in Pakistan (locally known as Photostat & Printing shops) handle hundreds of walk-in transactions daily from university students, legal professionals, corporate workers, and citizens needing government documentation. The standard operational workflow suffers from four major structural vulnerabilities:

```
+-------------------------------------------------------------------------------+
|                      TRADITIONAL VULNERABILITIES                              |
+-------------------------------------------------------------------------------+
| [1] USB Drive Viruses      Infected customer flash drives contaminate counter |
|                            terminals with Trojan droppers and shortcut worms. |
| [2] WhatsApp Bottlenecks   Shopkeepers must share personal phone numbers,     |
|                            cluttering phone storage and leaking contact info. |
| [3] Price Misunderstandings Disputes over single vs double-sided page rates,  |
|                            color toner pricing, and manual calculation errors.|
| [4] Manual Print Dialogs   Operators manually open files in Word/Acrobat,    |
|                            configure duplex and page numbers, slowing queues. |
+-------------------------------------------------------------------------------+
```

### 2.2 The Chhapai Intervention

Chhapai eliminates these bottlenecks through four dedicated engineering interventions:

- Zero-Install Mobile Portal: Operates completely inside mobile web browsers (Safari, Chrome) via QR code scan. No account creation, app download, or phone number authentication is required for basic walk-in usage.
- Roman Urdu Vernacular Interface: Built specifically for local comprehension in Pakistan, using Roman Urdu terminology (`File Upload Karein`, `Black & White`, `Copies Ki Tadaad`, `Kul Raqam`) formatted Left-to-Right (LTR) for natural interaction.
- Automated Document Ingestion and Conversion: Headless conversion converts DOCX, XLSX, PPTX, and image formats into standardized PDF files while strictly counting pages for pricing.
- Deterministic Silent Print Spooling: An embedded SumatraPDF worker automatically claims approved print jobs, sets hardware duplex and copy flags, routes monochrome jobs to black-and-white printers and multi-color jobs to designated color printers, and delivers silent output with zero human dialog interaction.

---

## 3. System Architecture & Topology

Chhapai is a TypeScript monorepo managed with pnpm workspaces. The supported
production topology keeps the API hosted and reachable over HTTPS:

```text
Customer phone browser
  -> Vercel Services web service (apps/web)
  -> Same-origin /api/v1 rewrite
  -> Vercel Services container API (apps/api + LibreOffice)
       -> PostgreSQL through Prisma
       -> Private Supabase staging and documents buckets
       -> LibreOffice and Sharp document conversion
       -> Socket.IO admin events plus desktop polling fallback
  -> Windows desktop counter app (apps/desktop)
       -> Authenticated PDF download from the API
       -> SumatraPDF silent printing

Customer originals do not pass through Vercel. The browser uploads directly
to private Supabase staging with a one-object signed URL, then the API
validates, converts, stores the final PDF, and deletes the staged original.
```

The desktop app is configured with the hosted API URL on first run. It does not
need the database password or Supabase service role key. The installer also
contains an embedded API for local or single-PC fallback testing. That fallback
requires `DATABASE_URL` in the environment and is not a complete public
deployment because customer phones need a reachable HTTPS API route.

Docker and Caddy provide a supported VPS deployment for the web portal and
API. The API can use private Supabase Storage from Docker. A persistent local
file volume is available only as an explicitly enabled single-instance option.

---

## 4. Complete Technology Stack Matrix

| Architectural Layer | Technology                  | Version    | Rationale & Responsibility                                                                  |
| :------------------ | :-------------------------- | :--------- | :------------------------------------------------------------------------------------------ |
| Workspace Tooling   | pnpm                        | 12.x / 9.x | Monorepo package linking, deterministic lockfiles, rapid parallel build caching.            |
| Typing & Contracts  | TypeScript                  | 5.9+       | Shared static typing across backend endpoints, database entities, and client interfaces.    |
| Schema Validation   | Zod                         | 4.6+      | Single source of truth for runtime validation in shared DTOs, API inputs, and web forms.    |
| Customer Web Portal | Next.js (App Router)        | 15.5+      | Mobile-first server-side rendering, instant page transitions, Tailwind CSS utility styling. |
| Administrative API  | NestJS                      | 11.2+      | Structured dependency injection, modular controllers, Throttler rate limiting, WebSockets.  |
| Database & ORM      | PostgreSQL + Prisma         | 17 / 6.19+ | Relational integrity, atomic row-level claim queries, type-safe database access client.     |
| Real-Time Events    | Socket.IO                   | 4.8+       | Low-latency duplex event transport for real-time counter queue synchronization.             |
| Desktop Container   | Electron                    | 42.11+      | Desktop integration, process isolation, background API spawning, Windows notifications.     |
| Silent Spooling     | SumatraPDF (pdf-to-printer) | 3.5+       | Portable, driver-agnostic silent printing bypassing Windows GUI print setup prompts.        |
| Unit Test Runner    | Vitest                      | 4.1+       | High-speed ESM unit test execution with zero-configuration TypeScript support.              |
| Mobile E2E Runner   | Playwright                  | 1.65+      | Mobile viewport Chromium automation verifying the end-to-end customer journey.              |

---

## 5. Deep Component Breakdown

### 5.1 Shared Core Package (`packages/shared`)

The shared library contains pure, environment-agnostic business logic and typing rules consumed by both the web app, the backend API, and the desktop renderer:

- Zod Validation Contracts: Strict validation schemas enforcing legal values for job submissions, file upload limits, shop rate updates, and quote queries.
- Finite State Machine: State progression rules ensuring print jobs only transition through legal sequences: `PENDING_APPROVAL` -> `APPROVED` -> `PRINTING` -> `COMPLETED`, or terminal branches `REJECTED`, `FAILED`, and `CANCELLED`.
- Integer Paisa Pricing Mathematics: Avoids floating-point precision inaccuracies by executing all currency math in integer paisas (1 PKR = 100 paisas) before dividing for display.
- Lexical Page Range Parser: Validates strict decimal page ranges such as `1-3, 5, 5-5, 8-10` and rejects overlapping, descending, hexadecimal, exponent, and signed forms.
- Paper Size Pricing: A4 uses the base rate. A3 and Legal use shop-configured multipliers, defaulting to 2.00 and 1.50.
- Roman Urdu Internationalization Dictionary: Vernacular dictionary mapping standard English phrases to conversational Roman Urdu.

### 5.2 Customer Mobile Portal (`apps/web`)

The customer web portal is tuned specifically for 360px-420px mobile screens:

- Zero Account Barrier: Customers do not need to register, remember passwords, or confirm emails; sessions are anchored to public tokens.
- Interactive File Dropzone: Drag-and-drop and touch-to-browse file selector supporting PDF, DOCX, XLSX, PPTX, JPG, and PNG files up to 50 MB.
- Quick Stepper Controls: Quantity stepper controls complemented by one-tap quick preset chips (`1`, `2`, `3`, `5`, `10`).
- Visual Configuration Swatches: Visual toggle cards for Color Mode (Monochrome vs Vibrant Color) and Paper Sides (Single-sided vs Double-sided).
- Transparent Calculation Box: Dynamic breakdown displaying computed pages, copy quantities, unit rates, and final total in PKR.
- Floating Frosted-Glass Action Bar: Elevated bottom bar with backdrop blur ensuring price and submission controls are always reachable.
- High-Contrast Token Badge: Clear `#042` numeric token presentation with a one-click clipboard copy utility and visual confirmation.
- 4-Stage Progressive Timeline: Visual progress tracker displaying submission, shopkeeper approval, active printing, and collection readiness.
- Active Order Persistence: Saves the latest active token in browser `localStorage` to allow returning customers to check order status with a single tap.

### 5.3 Administrative Backend Service (`apps/api`)

The backend API handles authentication, business validation, file persistence, and worker management:

- Modular Architecture: Dedicated domain modules for `Auth`, `Shops`, `Uploads`, `Jobs`, `Quotes`, and `Cron`.
- Security & Rate Limiting: Protected by `@nestjs/throttler` with route-specific limits for login, uploads, and job creation. Ordinary status polling and admin requests use the default limit.
- 15-Minute Account Lockout: Automatically locks administrative accounts following 5 consecutive failed login attempts to stop brute-force attacks.
- Concurrency-Safe State Transitions: Approve, reject, cancel, retry, claim, complete, fail, public cancel, and cron transitions use conditional updates so a lost race returns HTTP 409 instead of overwriting a newer state.
- Maintenance Cron: Runs every 10 minutes to expire stale pending jobs, remove orphan uploads, fail stale printing jobs, and delete finished job files after the shop retention period. Failed job files are retained while retry is possible.
- Private Object Storage: Production uploads are stored in a private Supabase Storage bucket through a server-only service role key. Local disk storage is an explicit development fallback.

### 5.4 Counter Terminal Desktop Application (`apps/desktop`)

The desktop application provides counter operators with a fast, high-volume workflow. In production it is a client of the hosted API. The packaged app also contains an embedded API for local fallback testing:

- Hosted API First Run: The operator enters the hosted API URL on the login screen. The URL is validated, normalized, and persisted. Changing it clears the previous session.
- Embedded Local Fallback: The Electron main process can start the bundled API on port 3001 for local testing. `DATABASE_URL` must be supplied through the environment; the installer contains no database credential. If `JWT_ACCESS_SECRET` is not supplied, the desktop generates a per-install random secret and stores it encrypted with Electron `safeStorage`.
- Persistent Real-Time Queue: Subscribes to the `/admin` Socket.IO namespace for instant updates without manual page refreshes.
- Audio & Visual Notification: Emits a custom Web Audio chime when a new job arrives, flashes the Windows taskbar, and triggers native Windows notifications when minimized.
- Document Preview Panel: Embeds a PDF preview viewer allowing operators to check document layout and formatting before printing.
- Live Price Override: Owners can adjust the final price for custom bindings, stapling, or discounts. Staff can operate the queue but cannot override prices or change shop settings.
- Ergonomic Keyboard Accelerators: Operators can approve jobs using `A` or `Enter`, reject jobs using `R`, and cycle through queue items using `Arrow Up` and `Arrow Down`.
- Daily Sales Analytics: Calculates real-time daily metrics (Total Jobs, Pages Printed, Gross Revenue in PKR, Monochrome vs Color Split) with one-click CSV report export.
- Counter QR Poster Generator: Generates and prints custom SVG and PNG posters for the shop counter, including the shop name, phone number, and direct URL.
- Windows System Tray Integration: Minimizes cleanly to the Windows notification tray, maintaining queue monitoring in the background.

### 5.5 Hardware Silent Spooler Engine (`SumatraPDF`)

Physical output is handled by a deterministic background worker:

- Native Standalone Binaries: Integrates `pdf-to-printer`, bundling a self-contained SumatraPDF executable that sends jobs directly to the Windows print spooler without GUI dialogs.
- Smart Hardware Routing: Automatically routes monochrome jobs to the configured black-and-white printer and multi-color jobs to the color printer.
- Hardware Flag Translation: Correctly translates user options into physical print spooler arguments, including copy counts, simplex versus duplex (`duplexlong`), and page subsets.
- Startup Backlog Sync: Automatically queries the database on startup, claims any approved jobs that remained unprinted while the app was closed, and spools them in sequence.
- Error Interception: Catches operating system spooler failures (paper jams, spooler offline, out of toner), flags the job status as `FAILED`, and provides a one-click manual retry interface.

---

## 6. Hosted Operational Model

| Tier | Production choice | Responsibility |
| :--- | :--- | :--- |
| Customer web portal | Vercel Services Next.js service | Mobile upload, quote, token, and status pages |
| API | Vercel Services container or Docker on a VPS | Auth, conversion, jobs, Socket.IO, scheduled maintenance, storage access |
| Database | Supabase Postgres or PostgreSQL 16 | Shops, users, uploads metadata, jobs, audit events |
| File storage | Private Supabase staging and documents buckets | Short-lived originals and converted PDFs |
| Counter app | Windows Electron app | Queue, preview, settings, reports, silent printing |

The API host needs LibreOffice for Office conversion and outbound access to
PostgreSQL and Supabase Storage. Vercel Services and Schedules are beta
features. Hobby quotas, cold starts, scale-to-zero, and 15 minute schedule
jitter make this a pilot topology, not a production guarantee. Free tiers may
pause, throttle, or run out of quota, so a real shop should monitor health,
storage, database connections, and conversion failures instead of assuming
zero-cost hosting is always available.

See [docs/SETUP.md](docs/SETUP.md) for exact Supabase bucket, environment,
migration, seed, Vercel, Docker, desktop, and pilot checklist steps.

---

## 7. Monorepo Organization

```
Chhapai/
├── .github/
│   └── workflows/
│       └── release.yml          # Automated Windows installer release pipeline
├── apps/
│   ├── api/                     # NestJS 11 backend API
│   │   ├── prisma/              # Prisma schema, migrations, seeders
│   │   ├── src/                 # Controllers, services, gateways, guards
│   │   └── test/                # API unit and integration test specs
│   ├── desktop/                 # Electron desktop application
│   │   ├── src/
│   │   │   ├── main/            # Electron main process & serverManager
│   │   │   ├── preload/         # Context bridge IPC definitions
│   │   │   └── renderer/        # React 19 UI components, state, hooks
│   │   └── tests/               # Desktop state and print worker tests
│   └── web/                     # Customer mobile web portal (Next.js 15)
│       ├── e2e/                 # Playwright mobile viewport end-to-end tests
│       └── src/
│           └── app/             # Next.js App Router pages and layouts
├── docker/
│   ├── Dockerfile.api           # Debian container with LibreOffice headless
│   ├── Dockerfile.web           # Standalone Next.js container
│   ├── docker-compose.yml       # Production self-hosting orchestration
│   ├── Caddyfile                # Automatic HTTPS reverse proxy config
│   └── backup.sh                # Automated database backup script
├── docs/
│   ├── DECISIONS.md             # Architectural Decision Records (ADR 001 - 009)
│   └── SETUP.md                 # Production deployment & operations handbook
├── packages/
│   └── shared/                  # Shared Zod schemas, integer math, types, i18n
├── package.json                 # Monorepo root manifest
├── pnpm-workspace.yaml          # Monorepo workspace configuration
├── vercel.json                  # Vercel Services, rewrites, region, schedule
└── README.md                    # Technical documentation
```

---

## 8. Automated Testing

Chhapai has Vitest suites for shared logic, API services, security
configuration, storage, conversion, desktop state, Electron validation, and
print-worker behavior. The Playwright customer flow runs the web app on a
mobile viewport with mocked API responses.

Passing tests do not replace a real database, hosted deployment, Windows
printer, or shop pilot. CI runs typechecks, unit tests, builds for shared,
API, web, and desktop, and the Playwright customer flow.

```bash
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
```

---

## 9. Setup & Development Guide

### 9.1 Prerequisites

- Node.js: Version 20.x or 24.x LTS.
- pnpm: Version 12.21.0, matching `packageManager` in `package.json`.
- Git: Version 2.40+ installed and configured.
- Operating System: Windows 10/11 is required to test native SumatraPDF hardware spooling. (Linux and macOS can run API and Web components).

### 9.2 Clone & Install

```bash
git clone https://github.com/abdulhayykhan/Chhapai.git
cd Chhapai
pnpm install --frozen-lockfile
```

### 9.3 Environment Configuration

```bash
cp .env.example .env
cp apps/api/.env.example apps/api/.env
```

Replace every `REPLACE_` value with a unique real value. Production API
configuration requires `DATABASE_URL`, a random `JWT_ACCESS_SECRET` of at
least 32 characters, exact `CORS_ORIGINS`, `PUBLIC_WEB_URL`, and private
Supabase Storage settings:

```env
CHHAPAI_STORAGE_DRIVER=supabase
SUPABASE_URL=https://REPLACE_WITH_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=REPLACE_WITH_SERVER_ONLY_SERVICE_ROLE_KEY
SUPABASE_STORAGE_BUCKET=chhapai-documents
SUPABASE_STAGING_BUCKET=chhapai-staging
CRON_SECRET=REPLACE_WITH_AT_LEAST_32_RANDOM_CHARACTERS
INTERNAL_CRON_ENABLED=false
CONVERSION_MAX_QUEUE=1
```

`SUPABASE_SERVICE_ROLE_KEY` is server-only. Never place it in Vercel public
variables, browser code, desktop settings, Git, or chat. On Vercel Services,
leave `NEXT_PUBLIC_API_URL` unset so web uses same-origin `/api/v1`; set it
only for a separately hosted web app. Local disk storage is
available only by explicitly setting `CHHAPAI_STORAGE_DRIVER=local` for development,
or by also setting `ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true` for a deliberate
single-instance deployment with a persistent volume.

### 9.4 Database Migrations & Seed Data

```bash
pnpm --filter @chhapai/shared build
pnpm --filter @chhapai/api prisma:generate
pnpm --filter @chhapai/api prisma:deploy
pnpm --filter @chhapai/api prisma:seed
```

Seed credentials are never defaulted. Set `SEED_ADMIN_EMAIL` and a strong
`SEED_ADMIN_PASSWORD` before seeding. The seeded shop slug defaults to
`main-branch` unless `SEED_SHOP_SLUG` is set. Change the owner password after
first login.

### 9.5 Starting Development Servers

```bash
# Terminal 1: Backend API
pnpm --filter @chhapai/api start:dev

# Terminal 2: Customer Mobile Web Portal
pnpm --filter @chhapai/web dev

# Terminal 3: Desktop Counter Application
# Use http://localhost:3001 as the server URL for the local API.
pnpm --filter @chhapai/desktop build
pnpm --filter @chhapai/desktop start
```

---

## 10. Packaging & Windows Release Workflow

The desktop application compiles into a Windows installer (`.exe`) bundling the Electron runtime, pre-compiled UI assets, the embedded local-fallback API, Prisma query engine binaries, and unpacked SumatraPDF silent spooling executables. Production counter use connects to the hosted API and does not require database or storage secrets on the shop PC.

### 10.1 Embedded Fallback Packaging Workflow

Packaging is orchestrated by `scripts/bundle-api.mjs` before invoking `electron-builder`:

1. Production API Staging: Executes `pnpm --filter @chhapai/api --prod deploy` into `apps/desktop/resources/api`.
2. Native Engine Inclusion: Detects and copies the Windows Prisma native query engine (`query_engine-windows.dll.node`) and `@prisma/client` runtime from the root pnpm store.
3. Node Modules Protection: Renames `node_modules` to `api_modules` inside the staging folder so electron-builder default exclusion filters do not discard required backend dependencies.
4. Runtime Restoration: On startup, `serverManager.ts` automatically restores `api_modules` or injects `NODE_PATH`, spawning the API via Electron's internal Node runtime (`process.execPath` with `ELECTRON_RUN_AS_NODE: 1`).

### 10.2 Local Compilation

```bash
# Build shared contracts and backend API
pnpm --filter @chhapai/shared build
pnpm --filter @chhapai/api build

# Build UI and package the all-in-one standalone installer
pnpm --filter @chhapai/desktop package
```

The installer is output under `apps/desktop/release/`. Release builds also produce `SHA256SUMS.txt`.

### 10.3 Automated GitHub Actions Pipeline

CI runs on pushes to `main`, pull requests, and manual dispatch. It installs
with the frozen lockfile, generates the Prisma client, typechecks, runs unit
tests, builds shared, API, web, and desktop, and runs the Playwright customer
flow.

The release workflow first runs the same verification job. Only after it
passes does the Windows job package the installer and create a SHA-256
checksum. Manual dispatch uploads a workflow artifact. A GitHub Release is
created only for a pushed `v*` tag.

---

## 11. Architectural Decision Records (ADRs)

| ADR Number | Subject                  | Architectural Decision                                                                                                                                               |
| :--------- | :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR 001    | Language Standardization | Selected Roman Urdu (`ur-roman.json`) formatted Left-to-Right for optimal local comprehension.                                                                       |
| ADR 002    | Monorepo Topology        | Implemented pnpm workspaces to share Zod schemas, types, and build scripts across all packages.                                                                      |
| ADR 003    | Pricing Calculations     | All financial calculations run in integer paisas (1 PKR = 100 paisas) to prevent floating-point rounding bugs.                                                       |
| ADR 004    | Atomic Claim Protocol    | Implemented conditional row-level database updates returning HTTP 409 Conflict to avoid double-printing.                                                             |
| ADR 005    | Outbound-Only Networking | Desktop client communicates using outbound HTTPS and WebSockets, working through restrictive CGNAT networks.                                                         |
| ADR 006    | SumatraPDF Engine        | Integrated SumatraPDF via `pdf-to-printer` for silent, driver-independent Windows spooling.                                                                          |
| ADR 007    | Headless Conversion      | LibreOffice converts Office files headlessly with an isolated profile, macro security settings, bounded queue, and subprocess timeouts. Docker runs the API as a non-root user. |
| ADR 008    | Automated Testing        | Vitest suites cover shared logic, API services, and desktop state. Several suites use mocks, so real database, printer, and shop pilot verification remain required. |
| ADR 009    | Hosted API Model         | Production uses a hosted NestJS API and private Supabase Storage. The embedded desktop API is a local fallback only.                                                   |
| ADR 010    | Required Secrets         | Database, JWT, seed, and storage secrets are explicit, validated, and never defaulted in code or docs.                                                                          |
| ADR 011    | Hosted API Model         | Hosted API and private object storage are the production path. Embedded desktop API is local fallback only.                                                                       |
| ADR 012    | Vercel Pilot Topology    | Vercel Services runs web plus container API in Mumbai. Direct staging upload, protected schedules, and desktop polling handle platform limits.                                     |

---

## 12. Security & Data Protection

Chhapai includes these security controls for retail walk-in environments:

1. Required Secrets: The API refuses to start without `DATABASE_URL` and a random `JWT_ACCESS_SECRET` of at least 32 characters. There are no default JWT secrets or default admin passwords.
2. Desktop Secret Handling: Hosted mode needs no database or storage secret on the shop PC. The embedded fallback reads `DATABASE_URL` from the environment and never writes secrets to a generated `.env` file. If `JWT_ACCESS_SECRET` is not supplied for that fallback, the desktop generates a per-install random secret and stores it encrypted with Electron `safeStorage`, which uses Windows DPAPI on Windows.
3. Explicit CORS Allowlist: HTTP and Socket.IO CORS accept only origins listed in `CORS_ORIGINS`, plus the documented defaults when the variable is unset. Wildcard CORS is rejected.
4. Upload and Rate Limits: Direct uploads use a database-backed 30 minute session, one generated staging key, declared type and size checks, atomic finalize claim, and actual byte validation during conversion. Multipart fallback has a hard 50 MB Multer limit. Login, upload, and job creation have route-specific throttles, while ordinary polling uses the default limit.
5. Private Storage and Retention: Originals use a private staging bucket and are deleted after finalize or expiry. Converted PDFs live in a separate private documents bucket accessed only by the API. Protected scheduled maintenance deletes finished job files after the shop retention period, which defaults to 60 minutes. Failed job files remain available for retry.
6. No Customer Accounts: Anonymous walk-in customers do not have permanent database user records created; jobs are linked to temporary anonymous tokens.

External blockers remain before a real deployment: rotate any previously exposed database credential, purge it from Git history, withdraw old installers, create the private staging bucket, apply the pending-upload migration, provision Vercel environment variables and domains, verify the beta Services deployment, and pass a real Windows printer pilot.

---

## 13. Author & Credits

Chhapai was conceived, architected, and built by [Abdul Hayy Khan](https://abdulhayykhan.dev).

- Developer: [Abdul Hayy Khan](https://abdulhayykhan.dev)
- Personal Portfolio: [abdulhayykhan.dev](https://abdulhayykhan.dev)
- GitHub Profile: https://github.com/abdulhayykhan
- Project Repository: https://github.com/abdulhayykhan/Chhapai

---

## 14. License and Third-Party Notices

This project is licensed under the MIT License.  
Copyright (c) 2026 [Abdul Hayy Khan](https://abdulhayykhan.dev).

### Third-Party Software Notices

- SumatraPDF: For silent Windows spooling, the desktop application interfaces with an unmodified standalone executable of SumatraPDF (provided through the open-source `pdf-to-printer` utility). SumatraPDF is free software licensed under the GNU General Public License v3 (GPLv3), incorporating rendering components from MuPDF under GNU AGPLv3. Chhapai is 100% free and open-source software and does not charge for or monetize SumatraPDF. Users may optionally supply a custom or updated SumatraPDF binary (such as recent 3.5+ or 3.7+ builds) by setting the `SUMATRAPDF_PATH` environment variable. Official project: https://www.sumatrapdfreader.org
