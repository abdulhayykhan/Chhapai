// Pure validation helpers shared by the Electron main process and the
// renderer. No Electron or Node imports here so every rule is unit-testable.
//
// Security model: the renderer is treated as untrusted. The main process
// re-validates every IPC payload with these helpers before acting on it, and
// api:fetch is pinned to the configured API origin (plus loopback origins
// for the local/single-PC fallback and development).

export const MAX_API_URL_LENGTH = 2048;
export const MAX_FETCH_URL_LENGTH = 4096;
export const MAX_FETCH_BODY_BYTES = 256 * 1024;
export const MAX_FETCH_HEADERS = 16;
export const MAX_HEADER_VALUE_LENGTH = 8192;
export const MAX_HEADERS_TOTAL_LENGTH = 16 * 1024;
export const MAX_JSON_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_BINARY_RESPONSE_BYTES = 64 * 1024 * 1024;
export const MAX_PRINT_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PRINTER_NAME_LENGTH = 256;
export const MAX_REFRESH_TOKEN_LENGTH = 8192;

export const PAPER_SIZES = ["A4", "A3", "LEGAL"] as const;
export type PaperSizeValue = (typeof PAPER_SIZES)[number];

export const LOCAL_FALLBACK_API_URL = "http://localhost:3001/api/v1";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * Normalize a user-entered API server address to the canonical base URL
 * ending in /api/v1, or return null when it is not acceptable.
 *
 * Rules:
 * - Bare hosts get https:// (http:// for loopback).
 * - Remote plain-http is rejected so credentials never travel in clear text;
 *   http is only allowed for loopback (local fallback / development).
 * - Embedded credentials, query strings and fragments are rejected.
 * - A path prefix is preserved (reverse-proxy deployments), e.g.
 *   https://example.pk/chhapai -> https://example.pk/chhapai/api/v1
 */
export function normalizeApiServerUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let raw = input.trim();
  if (!raw || raw.length > MAX_API_URL_LENGTH) return null;
  if (CONTROL_CHARS.test(raw) || /\s/.test(raw)) return null;

  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    const hostPart = raw.split("/")[0].split(":")[0];
    raw = `${isLoopbackHostname(hostPart) ? "http" : "https"}://${raw}`;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  if (!url.hostname) return null;
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    return null;
  }

  // Legacy local port migration (older builds pointed at :4000).
  if (isLoopbackHostname(url.hostname) && url.port === "4000") {
    url.port = "3001";
  }

  let pathname = url.pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/api")) {
    pathname = `${pathname}/v1`;
  } else if (!pathname.endsWith("/api/v1")) {
    pathname = `${pathname}/api/v1`;
  }

  return `${url.origin}${pathname}`;
}

export function isLoopbackApiUrl(serverUrl: string): boolean {
  try {
    return isLoopbackHostname(new URL(serverUrl).hostname);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Store (userData config) allowlist
// ---------------------------------------------------------------------------

export const STORE_KEYS = [
  "server_url",
  "refresh_token",
  "user_role",
  "sound_enabled",
  "autostart_enabled",
] as const;
export type StoreKey = (typeof STORE_KEYS)[number];

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function fail<T>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

export function validateStoreKey(key: unknown): ValidationResult<StoreKey> {
  if (
    typeof key === "string" &&
    (STORE_KEYS as readonly string[]).includes(key)
  ) {
    return { ok: true, value: key as StoreKey };
  }
  return fail(`Store key is not allowed: ${String(key).slice(0, 64)}`);
}

/**
 * Validate a store value for an allowlisted key. Returns the value to
 * persist (server_url is canonicalized).
 */
export function validateStoreValue(
  key: StoreKey,
  value: unknown,
): ValidationResult<string | boolean> {
  switch (key) {
    case "server_url": {
      const normalized = normalizeApiServerUrl(value);
      if (!normalized) {
        return fail(
          "Server URL is invalid. Use an https hosted API URL, or http://localhost for the local fallback.",
        );
      }
      return { ok: true, value: normalized };
    }
    case "refresh_token": {
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > MAX_REFRESH_TOKEN_LENGTH ||
        CONTROL_CHARS.test(value)
      ) {
        return fail("Refresh token value is invalid.");
      }
      return { ok: true, value };
    }
    case "user_role": {
      if (value !== "OWNER" && value !== "STAFF") {
        return fail("User role value is invalid.");
      }
      return { ok: true, value };
    }
    case "sound_enabled":
    case "autostart_enabled": {
      if (typeof value !== "boolean") {
        return fail(`${key} must be a boolean.`);
      }
      return { ok: true, value };
    }
  }
}

// ---------------------------------------------------------------------------
// api:fetch IPC
// ---------------------------------------------------------------------------

export type ApiFetchResponseType = "json" | "text" | "binary";

export interface ValidatedApiFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  responseType: ApiFetchResponseType;
}

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const ALLOWED_HEADERS = new Set([
  "authorization",
  "content-type",
  "accept",
  "x-request-id",
]);
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Validate an api:fetch payload against the configured API base URL.
 * Requests may only go to the configured origin, or to a loopback origin
 * (local fallback / development), and only under the API base path or the
 * health endpoint. Everything else is rejected before any network call.
 */
export function validateApiFetchRequest(
  payload: unknown,
  configuredServerUrl: string | null,
): ValidationResult<ValidatedApiFetch> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("api:fetch payload must be an object.");
  }
  const { url: rawUrl, options } = payload as {
    url?: unknown;
    options?: unknown;
  };

  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > MAX_FETCH_URL_LENGTH ||
    CONTROL_CHARS.test(rawUrl)
  ) {
    return fail("api:fetch URL is invalid.");
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return fail("api:fetch URL could not be parsed.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return fail("api:fetch only allows http(s) URLs.");
  }
  if (url.username || url.password) {
    return fail("api:fetch URLs must not contain credentials.");
  }
  if (url.hash) {
    return fail("api:fetch URLs must not contain a fragment.");
  }
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    return fail("api:fetch requires https for non-loopback hosts.");
  }

  const configured = configuredServerUrl
    ? normalizeApiServerUrl(configuredServerUrl)
    : null;
  const configuredUrl = configured ? new URL(configured) : null;
  const isConfiguredOrigin =
    configuredUrl !== null && url.origin === configuredUrl.origin;
  const isLoopback = isLoopbackHostname(url.hostname);

  if (!isConfiguredOrigin && !isLoopback) {
    return fail(
      "api:fetch is restricted to the configured API origin (or loopback for local development).",
    );
  }

  // Path must stay under the API base path, or hit the health endpoint.
  // For loopback development origins without a configured base, the
  // canonical /api/v1 base applies.
  const basePath =
    isConfiguredOrigin && configuredUrl
      ? configuredUrl.pathname
      : "/api/v1";
  const healthPaths = new Set([
    "/health",
    `${basePath.replace(/\/api\/v1$/, "")}/health`,
  ]);
  const underBase =
    url.pathname === basePath || url.pathname.startsWith(`${basePath}/`);
  if (!underBase && !healthPaths.has(url.pathname)) {
    return fail("api:fetch path is outside the API base path.");
  }

  if (
    options !== undefined &&
    (typeof options !== "object" || options === null || Array.isArray(options))
  ) {
    return fail("api:fetch options must be an object.");
  }
  const opts = (options ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(opts)) {
    if (!["method", "headers", "body", "responseType"].includes(key)) {
      return fail(`api:fetch option is not allowed: ${key.slice(0, 64)}`);
    }
  }

  const method =
    opts.method === undefined ? "GET" : String(opts.method).toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return fail(`api:fetch method is not allowed: ${method.slice(0, 16)}`);
  }

  const responseType =
    opts.responseType === undefined ? "json" : opts.responseType;
  if (
    responseType !== "json" &&
    responseType !== "text" &&
    responseType !== "binary"
  ) {
    return fail("api:fetch responseType is invalid.");
  }

  const headers: Record<string, string> = {};
  if (opts.headers !== undefined) {
    if (
      typeof opts.headers !== "object" ||
      opts.headers === null ||
      Array.isArray(opts.headers)
    ) {
      return fail("api:fetch headers must be an object.");
    }
    const entries = Object.entries(opts.headers as Record<string, unknown>);
    if (entries.length > MAX_FETCH_HEADERS) {
      return fail("api:fetch has too many headers.");
    }
    let totalLength = 0;
    for (const [name, value] of entries) {
      const lowerName = name.toLowerCase();
      if (!HEADER_NAME_PATTERN.test(name) || !ALLOWED_HEADERS.has(lowerName)) {
        return fail(`api:fetch header is not allowed: ${name.slice(0, 64)}`);
      }
      if (
        typeof value !== "string" ||
        value.length > MAX_HEADER_VALUE_LENGTH ||
        CONTROL_CHARS.test(value)
      ) {
        return fail(`api:fetch header value is invalid: ${lowerName}`);
      }
      totalLength += name.length + value.length;
      if (totalLength > MAX_HEADERS_TOTAL_LENGTH) {
        return fail("api:fetch headers are too large.");
      }
      headers[lowerName] = value;
    }
  }

  // Credentials (Authorization header or a request body such as a login)
  // may only go to the configured origin. Loopback development origins
  // stay reachable for unauthenticated checks, but a compromised renderer
  // cannot spray the session token at arbitrary local services. The local
  // fallback flow configures the loopback URL first, so it is unaffected.
  if (!isConfiguredOrigin && (headers["authorization"] || opts.body)) {
    return fail(
      "api:fetch credentials may only be sent to the configured API origin.",
    );
  }

  let body: string | undefined;
  if (opts.body !== undefined && opts.body !== null) {
    if (method === "GET") {
      return fail("api:fetch GET requests must not have a body.");
    }
    if (typeof opts.body !== "string") {
      return fail("api:fetch body must be a JSON string.");
    }
    if (new TextEncoder().encode(opts.body).byteLength > MAX_FETCH_BODY_BYTES) {
      return fail("api:fetch body is too large.");
    }
    const contentType = headers["content-type"];
    if (
      contentType !== undefined &&
      !/^application\/json\s*(;.*)?$/i.test(contentType)
    ) {
      return fail("api:fetch body must use application/json.");
    }
    body = opts.body;
  }

  return {
    ok: true,
    value: { url: url.toString(), method, headers, body, responseType },
  };
}

// ---------------------------------------------------------------------------
// print:pdf IPC
// ---------------------------------------------------------------------------

export interface ValidatedPrintParams {
  fileData: Uint8Array;
  copies: number;
  pages?: string;
  duplex: boolean;
  monochrome: boolean;
  paperSize?: PaperSizeValue;
  printer?: string;
}

const PAGE_RANGE_PATTERN = /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/;

export function validatePrintParams(
  params: unknown,
): ValidationResult<ValidatedPrintParams> {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return fail("Print parameters must be an object.");
  }
  const p = params as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    if (
      !["fileData", "copies", "pages", "duplex", "monochrome", "paperSize", "printer"].includes(
        key,
      )
    ) {
      return fail(`Print parameter is not allowed: ${key.slice(0, 64)}`);
    }
  }

  let fileData: Uint8Array;
  if (p.fileData instanceof ArrayBuffer) {
    fileData = new Uint8Array(p.fileData);
  } else if (p.fileData instanceof Uint8Array) {
    fileData = p.fileData;
  } else {
    return fail("Print fileData must be an ArrayBuffer or Uint8Array.");
  }
  if (fileData.byteLength === 0) {
    return fail("Print fileData is empty.");
  }
  if (fileData.byteLength > MAX_PRINT_FILE_BYTES) {
    return fail("Print fileData exceeds the maximum size.");
  }

  const copies = p.copies === undefined ? 1 : p.copies;
  if (
    typeof copies !== "number" ||
    !Number.isInteger(copies) ||
    copies < 1 ||
    copies > 100
  ) {
    return fail("Print copies must be an integer between 1 and 100.");
  }

  let pages: string | undefined;
  if (p.pages !== undefined && p.pages !== null && p.pages !== "") {
    if (
      typeof p.pages !== "string" ||
      p.pages.length > 100 ||
      !PAGE_RANGE_PATTERN.test(p.pages)
    ) {
      return fail("Print pages must look like 1-3,5,8-10.");
    }
    for (const part of p.pages.split(",")) {
      const [start, end] = part.split("-").map(Number);
      if (start < 1 || start > 10000 || (end !== undefined && (end < start || end > 10000))) {
        return fail("Print pages range is out of bounds.");
      }
    }
    pages = p.pages;
  }

  const duplex = p.duplex === undefined ? false : p.duplex;
  if (typeof duplex !== "boolean") {
    return fail("Print duplex must be a boolean.");
  }
  const monochrome = p.monochrome === undefined ? true : p.monochrome;
  if (typeof monochrome !== "boolean") {
    return fail("Print monochrome must be a boolean.");
  }

  let paperSize: PaperSizeValue | undefined;
  if (p.paperSize !== undefined && p.paperSize !== null && p.paperSize !== "") {
    if (!(PAPER_SIZES as readonly string[]).includes(String(p.paperSize))) {
      return fail("Print paperSize must be A4, A3 or LEGAL.");
    }
    paperSize = p.paperSize as PaperSizeValue;
  }

  let printer: string | undefined;
  if (p.printer !== undefined && p.printer !== null && p.printer !== "") {
    if (
      typeof p.printer !== "string" ||
      p.printer.length > MAX_PRINTER_NAME_LENGTH ||
      CONTROL_CHARS.test(p.printer)
    ) {
      return fail("Print printer name is invalid.");
    }
    printer = p.printer;
  }

  return {
    ok: true,
    value: { fileData, copies, pages, duplex, monochrome, paperSize, printer },
  };
}

// ---------------------------------------------------------------------------
// External URLs + misc IPC
// ---------------------------------------------------------------------------

/** External links opened in the system browser: https only. */
export function validateExternalUrl(input: unknown): ValidationResult<string> {
  if (
    typeof input !== "string" ||
    input.length === 0 ||
    input.length > MAX_FETCH_URL_LENGTH ||
    CONTROL_CHARS.test(input)
  ) {
    return fail("External URL is invalid.");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail("External URL could not be parsed.");
  }
  if (url.protocol !== "https:") {
    return fail("External URLs must use https.");
  }
  if (url.username || url.password) {
    return fail("External URLs must not contain credentials.");
  }
  return { ok: true, value: url.toString() };
}

export function validateBoolean(
  value: unknown,
  name: string,
): ValidationResult<boolean> {
  if (typeof value !== "boolean") return fail(`${name} must be a boolean.`);
  return { ok: true, value };
}
