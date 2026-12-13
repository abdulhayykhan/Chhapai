# Chhapai Deployment and Setup Guide

Chhapai is built by [Abdul Hayy Khan](https://abdulhayykhan.dev).

This guide describes the supported production path and the local development
fallback. Chhapai is pilot-stage software. Do not call a deployment
production-ready until credential rotation, deployment verification, and a
real Windows printer pilot have passed.

## 1. Supported architecture

Production uses four separate parts:

1. Customer web portal on Vercel or another HTTPS web host.
2. Hosted NestJS API on a public HTTPS domain, for example
   `https://api.yourshop.pk`.
3. PostgreSQL database, for example Supabase Postgres.
4. Private Supabase Storage bucket for uploaded and converted PDFs.
5. Windows desktop counter app configured with the hosted API URL. The desktop
   app receives jobs over HTTPS and Socket.IO, downloads the PDF through the
   authenticated API, and prints through SumatraPDF.

The desktop installer also contains an embedded API for local or single-PC
fallback testing. That fallback requires `DATABASE_URL` in the environment and
is not the supported public production topology. A customer phone cannot reach
an API that only listens on the shop PC unless a separate public route is
provisioned.

Docker and Caddy remain a supported hosted deployment for a VPS. The API can
use private Supabase Storage from Docker, or a persistent local volume only
when the operator explicitly enables that single-instance option.

## 2. Security prerequisites

Before provisioning a real shop:

- Rotate any database password that was ever committed, shared, or bundled in
  an installer. Do not reuse it.
- Remove old installers and purge exposed secrets from Git history before
  publishing a replacement release.
- Delete old generated `.env` files from installed desktop copies.
- Generate a unique `JWT_ACCESS_SECRET` of at least 32 random characters.
- Create the Supabase Storage bucket as private. Do not make it public.
- Keep `SUPABASE_SERVICE_ROLE_KEY` only on the API server. It must never be
  placed in Vercel public variables, browser code, desktop settings, Git, or
  chat.
- Use HTTPS for the web portal and API. Configure `CORS_ORIGINS` with exact
  web origins only. Wildcards are rejected.
- Seed the first owner with an explicit strong password, then change it after
  first login.

## 3. Supabase provisioning

### Database

1. Create or select the Supabase project.
2. Rotate the database password if the project was used by an older Chhapai
   build.
3. Copy the pooled PostgreSQL connection string from the Supabase dashboard
   into the API host secret manager as `DATABASE_URL`.
4. Do not paste the connection string into chat or commit it to Git.

### Private storage bucket

1. Open Supabase Storage.
2. Create a bucket named `chhapai-documents`.
3. Keep the bucket private.
4. Set the bucket file size limit to at least 50 MB if the plan allows it.
5. Copy the project URL into the API environment as `SUPABASE_URL`.
6. Copy the service role key into the API host secret manager as
   `SUPABASE_SERVICE_ROLE_KEY`.
7. Set `SUPABASE_STORAGE_BUCKET=chhapai-documents`.

The API accesses objects with the service role key. Customers and desktop
users never receive direct bucket credentials or public object URLs.

## 4. API environment

Set these values on the hosted API only:

```env
NODE_ENV=production
PORT=4000
DATABASE_URL=REPLACE_WITH_POSTGRESQL_CONNECTION_STRING
JWT_ACCESS_SECRET=REPLACE_WITH_AT_LEAST_32_RANDOM_CHARACTERS
PUBLIC_WEB_URL=https://yourshop.pk
CORS_ORIGINS=https://yourshop.pk,https://www.yourshop.pk
STORAGE_DRIVER=supabase
SUPABASE_URL=https://REPLACE_WITH_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=REPLACE_WITH_SERVER_ONLY_SERVICE_ROLE_KEY
SUPABASE_STORAGE_BUCKET=chhapai-documents
TZ=Asia/Karachi
LIBREOFFICE_PATH=/usr/bin/soffice
CONVERSION_MAX_QUEUE=5
CONVERSION_TIMEOUT_MS=60000
```

For local development only, local disk storage can be selected explicitly:

```env
NODE_ENV=development
STORAGE_DRIVER=local
STORAGE_PATH=./data/files
ALLOW_LOCAL_STORAGE_IN_PRODUCTION=false
```

In production, local storage fails unless
`ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true` is set deliberately. Use that option
only for a single API instance with a persistent, backed-up volume.

## 5. Database migration and first shop seed

Run migrations from a trusted operator machine or deployment job with the API
environment available:

```bash
pnpm install --frozen-lockfile
pnpm --filter @chhapai/shared build
pnpm --filter @chhapai/api prisma:generate
pnpm --filter @chhapai/api prisma:deploy
```

Seed one shop and its first owner. The seed requires explicit values:

```env
SEED_SHOP_SLUG=main-branch
SEED_SHOP_NAME=Chhapai Main Branch
SEED_ADMIN_EMAIL=REPLACE_WITH_OWNER_EMAIL
SEED_ADMIN_PASSWORD=REPLACE_WITH_STRONG_ADMIN_PASSWORD
```

```bash
pnpm --filter @chhapai/api prisma:seed
```

The seed is intentionally not a public signup endpoint. Additional shops and
staff users should be provisioned by an operator through a controlled admin
process or database task until a dedicated provisioning UI is added. Staff can
operate the queue, but only owners can change shop settings or override prices.

## 6. Hosted API deployment

The API host must provide:

- Node.js 20 or newer.
- LibreOffice Writer, Calc, and Impress for Office conversion.
- Outbound HTTPS access to PostgreSQL and Supabase Storage.
- A public HTTPS domain with WebSocket support for Socket.IO.
- Enough memory for uploads up to the configured 50 MB hard limit and document
  conversion.
- Process supervision and restart on failure.

Build and start commands:

```bash
pnpm install --frozen-lockfile
pnpm --filter @chhapai/shared build
pnpm --filter @chhapai/api prisma:generate
pnpm --filter @chhapai/api build
node apps/api/dist/main.js
```

Verify the API after deployment:

```bash
curl -f https://api.yourshop.pk/health
curl -f https://api.yourshop.pk/api/v1/public/shops/main-branch
```

The health endpoint returns a non-200 response when the database is down.

## 7. Docker and VPS deployment

Docker Compose runs PostgreSQL, the API, the web portal, and Caddy. It still
requires real secrets in `.env`. For the recommended storage path, configure
the Supabase Storage variables from section 4.

```bash
cp .env.example .env
# Edit .env locally. Never commit it.
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml exec api pnpm --filter @chhapai/api prisma:deploy
docker compose -f docker/docker-compose.yml exec api pnpm --filter @chhapai/api prisma:seed
curl -f https://api.yourshop.pk/health
```

DNS must point both domains to the VPS:

- `yourshop.pk` to the VPS public IP.
- `api.yourshop.pk` to the VPS public IP.

Open ports 80 and 443. Caddy obtains HTTPS certificates and proxies WebSocket
traffic to the API.

For a single-instance VPS using the Compose persistent file volume instead of
Supabase Storage, set all three values explicitly:

```env
STORAGE_DRIVER=local
ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true
STORAGE_PATH=/data/files
```

That mode is not suitable for multiple API instances or multiple shop PCs
sharing one queue.

## 8. Customer web deployment on Vercel

Set only this public value in Vercel:

```env
NEXT_PUBLIC_API_URL=https://api.yourshop.pk/api/v1
```

Do not add `DATABASE_URL`, `JWT_ACCESS_SECRET`, or
`SUPABASE_SERVICE_ROLE_KEY` to Vercel. Production Vercel builds fail if
`NEXT_PUBLIC_API_URL` is missing.

After deployment, open the shop URL directly:

```text
https://yourshop.pk/s/main-branch
```

The QR poster generated by the desktop app uses `PUBLIC_WEB_URL` from the API
environment plus the shop slug.

## 9. Windows desktop counter setup

1. Install the current Chhapai desktop build.
2. On first run, enter the hosted API URL, for example
   `https://api.yourshop.pk`. The app normalizes it to `/api/v1`.
3. Sign in with the seeded owner account.
4. Change the owner password after first login.
5. Open Settings and select the black-and-white and color printers.
6. Confirm A4, A3, and Legal price multipliers.
7. Generate and print the counter QR poster.
8. Keep the desktop app running or minimized to the tray during shop hours.

The desktop app does not need the database password or Supabase service role
key in hosted mode. Do not enter server secrets into desktop settings.

### Embedded local fallback

The embedded API is only for local testing or a controlled single-PC setup. It
requires `DATABASE_URL` in the Windows environment before launch. If
`JWT_ACCESS_SECRET` is not supplied, the desktop generates a per-install secret
and stores it encrypted with Electron `safeStorage`. Customer phones still
need a reachable public API route, so this mode is not a complete public
deployment by itself.

## 10. Local development

Prerequisites:

- Node.js 20 or newer.
- pnpm 12.21.0.
- PostgreSQL.
- LibreOffice for Office conversion tests.
- Windows for real SumatraPDF printer testing.

```bash
pnpm install --frozen-lockfile
cp apps/api/.env.example apps/api/.env
# Edit apps/api/.env locally.
pnpm --filter @chhapai/shared build
pnpm --filter @chhapai/api prisma:generate
pnpm --filter @chhapai/api prisma:deploy
pnpm --filter @chhapai/api prisma:seed
```

Run each app in a separate terminal:

```bash
pnpm --filter @chhapai/api start:dev
pnpm --filter @chhapai/web dev
pnpm --filter @chhapai/desktop dev:renderer
```

For desktop development against the local API, set the server URL to
`http://localhost:3001` on the login screen.

Verification commands:

```bash
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
```

## 11. Final pilot checklist

Do not open the shop flow to real customers until every item passes:

- [ ] Exposed database password rotated and old value no longer works.
- [ ] Git history purged and old installer withdrawn or replaced.
- [ ] Private Supabase bucket exists and is not public.
- [ ] API health returns 200 and public shop lookup succeeds over HTTPS.
- [ ] Vercel production build uses the hosted `NEXT_PUBLIC_API_URL`.
- [ ] Desktop login works with the hosted API URL after app restart.
- [ ] QR poster opens the correct shop slug on a real phone.
- [ ] PDF, DOCX, XLSX, PPTX, JPG, and PNG uploads convert and quote correctly.
- [ ] A4, A3, Legal, color, black-and-white, single-sided, double-sided,
      copies, and page ranges price correctly.
- [ ] Pending, approved, printing, completed, rejected, failed, retry, and
      cancelled states behave correctly.
- [ ] Staff cannot change settings or override prices. Owner can.
- [ ] Password change revokes old sessions and requires a fresh login.
- [ ] Socket reconnect works after network interruption and token expiry.
- [ ] Real black-and-white and color printers print silently with correct
      copies, duplex, paper size, and page range.
- [ ] Paper-out or printer-offline failure is visible and retry works after
      the printer is fixed.
- [ ] Completed and rejected files are deleted after retention. Failed job
      files remain available for retry.
- [ ] Daily report matches Asia/Karachi business day totals.
- [ ] Backup and restore procedure has been tested.

## 12. Access needed from the operator

Local code work does not need platform access. Deployment and pilot work may
need operator-approved access to:

- Supabase dashboard or a secure connect flow for database password rotation,
  private bucket creation, and server-only key provisioning.
- API hosting provider for environment variables, domain, logs, and deployment.
- Vercel project for `NEXT_PUBLIC_API_URL` and production deployment.
- DNS provider for web and API domains.
- A Windows PC with the real shop printers for final pilot testing.

Never paste passwords, database URLs, tokens, or service role keys into chat.
Use the secure vault or platform connect flow when access is required.
