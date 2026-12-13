# Chhapai API

Hosted NestJS API. Customer files live in a private Supabase Storage
bucket in production; local disk is an explicit development fallback.

## Storage configuration

| Variable                            | Meaning                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `CHHAPAI_STORAGE_DRIVER`                    | `supabase` or `local`. Required in production.                           |
| `SUPABASE_URL`                      | Supabase project URL, https in production.                               |
| `SUPABASE_SERVICE_ROLE_KEY`         | Server-only service role key. Never expose it to web or desktop clients. |
| `SUPABASE_STORAGE_BUCKET`           | Private bucket name, defaults to `chhapai-documents`.                    |
| `STORAGE_PATH`                      | Local disk directory when `CHHAPAI_STORAGE_DRIVER=local`.                        |
| `ALLOW_LOCAL_STORAGE_IN_PRODUCTION` | Must be `true` to use local disk with `NODE_ENV=production`.             |

The API refuses to start when the driver is unset in production, when
local disk is selected in production without the explicit opt-in, or when
Supabase configuration is partial. The bucket must be private: the API
reads and writes objects with the service role key and never hands out
public or signed URLs.

## Conversion configuration

| Variable                | Meaning                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `LIBREOFFICE_PATH`      | Explicit `soffice` binary path. When set it is authoritative.                                                 |
| `CONVERSION_MAX_QUEUE`  | Conversions allowed to wait behind the running one (default 5). Extra uploads get HTTP 503 `CONVERSION_BUSY`. |
| `CONVERSION_TIMEOUT_MS` | Hard timeout for every conversion subprocess (default 60000).                                                 |
| `CONVERSION_ALLOW_WSL`  | Windows only opt-in WSL LibreOffice fallback (default off).                                                   |
| `IMAGE_MAX_PIXELS`      | Maximum decoded image pixels (default 50000000).                                                              |

LibreOffice runs headless with an isolated temporary user profile and
macro security at the highest level for every conversion.

## Provisioning a shop

There is no public provisioning endpoint. Provisioning is an explicit
operator action:

1. Set `DATABASE_URL`, `SEED_SHOP_SLUG`, `SEED_SHOP_NAME`,
   `SEED_ADMIN_EMAIL` and a strong `SEED_ADMIN_PASSWORD` in the
   environment (see `.env.example`). Placeholder values are rejected.
2. Apply migrations: `pnpm --filter @chhapai/api prisma:deploy`
   (or the equivalent local binary in this package).
3. Run the seed once: `pnpm --filter @chhapai/api prisma:seed`.

With `NODE_ENV=production` the seed additionally requires
`SEED_ALLOW_PRODUCTION=true`, so a stray seed run cannot create accounts
on a live database. The seed is idempotent: an existing shop keeps its
settings, and an existing admin email belonging to a different shop is
rejected instead of reassigned. Remove `SEED_ADMIN_PASSWORD` from the
environment after provisioning.
