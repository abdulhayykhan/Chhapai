import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as fs from "fs/promises";
import * as path from "path";
import { nanoid } from "nanoid";
import { ErrorCode } from "@chhapai/shared";
import { AppException } from "../common/exceptions/app.exception.js";

export interface StorageService {
  save(
    buffer: Buffer,
    extension: string,
  ): Promise<{ fileKey: string; sizeBytes: number }>;
  get(fileKey: string): Promise<Buffer>;
  delete(fileKey: string): Promise<void>;
  exists(fileKey: string): Promise<boolean>;
  /** True when browsers can upload originals directly to private staging. */
  readonly supportsDirectUpload: boolean;
  createStagingUpload?(
    stagingKey: string,
  ): Promise<{ uploadUrl: string; expiresInSeconds: number }>;
  downloadStaging?(stagingKey: string, maxBytes: number): Promise<Buffer>;
  deleteStaging?(stagingKey: string): Promise<void>;
  /**
   * Local driver: absolute filesystem path.
   * Remote driver: the object key itself (there is no local path).
   */
  getFilePath(fileKey: string): string;
}

export type StorageDriver = "supabase" | "local";

export interface LocalStorageConfig {
  driver: "local";
  storagePath: string;
}

export interface SupabaseStorageConfig {
  driver: "supabase";
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket: string;
  stagingBucket: string;
}

export type StorageConfig = LocalStorageConfig | SupabaseStorageConfig;

export const DEFAULT_SUPABASE_STORAGE_BUCKET = "chhapai-documents";
export const DEFAULT_SUPABASE_STAGING_BUCKET = "chhapai-staging";

const PLACEHOLDER_MARKERS = [
  "replace",
  "change-me",
  "change_me",
  "example",
  "placeholder",
];

function isPlaceholder(value: string): boolean {
  const normalized = value.toLowerCase();
  return PLACEHOLDER_MARKERS.some((marker) => normalized.includes(marker));
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Resolves and validates storage configuration from environment values.
 *
 * Rules:
 * - CHHAPAI_STORAGE_DRIVER must be "supabase" or "local" when set.
 * - In production the driver must be chosen explicitly. Local disk in
 *   production additionally requires ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true,
 *   because hosted deployments usually have an ephemeral filesystem.
 * - Outside production an unset driver defaults to local disk for
 *   development, unless Supabase variables are present, in which case the
 *   Supabase configuration must be complete (partial config fails loudly
 *   instead of silently falling back to local disk).
 * - Supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
 *   SUPABASE_STORAGE_BUCKET defaults to "chhapai-documents" and must be a
 *   private bucket. The service role key is server-only and is never
 *   included in error messages.
 */
export function resolveStorageConfig(
  env: Record<string, string | undefined>,
): StorageConfig {
  const isProduction = env.NODE_ENV?.trim() === "production";
  // CHHAPAI_ prefix matters: plain STORAGE_DRIVER is read by Buildah during
  // Vercel container builds and breaks them ("driver not supported"). The
  // legacy name is still accepted for non-container deployments.
  const driverRaw = clean(
    env.CHHAPAI_STORAGE_DRIVER ?? env.STORAGE_DRIVER,
  )?.toLowerCase();

  if (driverRaw && driverRaw !== "supabase" && driverRaw !== "local") {
    throw new Error('CHHAPAI_STORAGE_DRIVER must be either "supabase" or "local".');
  }

  const supabaseUrl = clean(env.SUPABASE_URL);
  const serviceRoleKey = clean(env.SUPABASE_SERVICE_ROLE_KEY);
  const bucket = clean(env.SUPABASE_STORAGE_BUCKET);
  const stagingBucket = clean(env.SUPABASE_STAGING_BUCKET);
  const hasAnySupabaseConfig = Boolean(supabaseUrl || serviceRoleKey);

  let driver: StorageDriver;
  if (driverRaw === "supabase" || driverRaw === "local") {
    driver = driverRaw;
  } else if (isProduction) {
    throw new Error(
      "CHHAPAI_STORAGE_DRIVER must be set in production. Use CHHAPAI_STORAGE_DRIVER=supabase " +
        "with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or explicitly opt " +
        "into local disk with CHHAPAI_STORAGE_DRIVER=local and " +
        "ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true.",
    );
  } else if (hasAnySupabaseConfig) {
    // Supabase variables were provided without an explicit driver: treat
    // that as intent to use Supabase so partial config fails below rather
    // than silently writing customer files to local disk.
    driver = "supabase";
  } else {
    driver = "local";
  }

  if (driver === "local") {
    if (
      isProduction &&
      clean(env.ALLOW_LOCAL_STORAGE_IN_PRODUCTION)?.toLowerCase() !== "true"
    ) {
      throw new Error(
        "CHHAPAI_STORAGE_DRIVER=local is not allowed in production unless " +
          "ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true is set explicitly. " +
          "Use CHHAPAI_STORAGE_DRIVER=supabase for hosted deployments.",
      );
    }
    return {
      driver: "local",
      storagePath: clean(env.STORAGE_PATH) || "./data/files",
    };
  }

  const missing: string[] = [];
  if (!supabaseUrl) missing.push("SUPABASE_URL");
  if (!serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Supabase storage is selected but configuration is incomplete. ` +
        `Missing: ${missing.join(", ")}.`,
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(supabaseUrl as string);
  } catch {
    throw new Error("SUPABASE_URL must be a valid URL.");
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error("SUPABASE_URL must be an http or https URL.");
  }
  if (isProduction && parsedUrl.protocol !== "https:") {
    throw new Error("SUPABASE_URL must use https in production.");
  }
  if (isPlaceholder(supabaseUrl as string)) {
    throw new Error("SUPABASE_URL still contains a placeholder value.");
  }
  if (isPlaceholder(serviceRoleKey as string)) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY still contains a placeholder value.",
    );
  }

  const resolvedBucket = bucket || DEFAULT_SUPABASE_STORAGE_BUCKET;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(resolvedBucket)) {
    throw new Error("SUPABASE_STORAGE_BUCKET contains invalid characters.");
  }
  const resolvedStagingBucket =
    stagingBucket || DEFAULT_SUPABASE_STAGING_BUCKET;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(resolvedStagingBucket)) {
    throw new Error("SUPABASE_STAGING_BUCKET contains invalid characters.");
  }
  if (resolvedStagingBucket === resolvedBucket) {
    throw new Error(
      "SUPABASE_STAGING_BUCKET must differ from SUPABASE_STORAGE_BUCKET.",
    );
  }

  return {
    driver: "supabase",
    supabaseUrl: (supabaseUrl as string).replace(/\/+$/, ""),
    serviceRoleKey: serviceRoleKey as string,
    bucket: resolvedBucket,
    stagingBucket: resolvedStagingBucket,
  };
}

function sanitizeExtension(extension: string): string {
  const base = path.basename(extension || ".pdf").toLowerCase();
  const match = base.match(/^\.?([a-z0-9]{1,10})$/);
  return match ? `.${match[1]}` : ".bin";
}

function generateFileKey(extension: string): string {
  return `${Date.now()}-${nanoid(16)}${sanitizeExtension(extension)}`;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * Validates a stored file key before it is used in a filesystem path or a
 * remote object URL. Keys are generated by save(), so anything containing
 * traversal, backslashes, absolute paths or control characters is rejected.
 */
export function assertSafeFileKey(fileKey: string): string {
  if (
    !fileKey ||
    fileKey.length > 512 ||
    !SAFE_KEY.test(fileKey) ||
    fileKey.includes("..") ||
    fileKey.includes("//") ||
    fileKey.endsWith("/")
  ) {
    throw new AppException(
      ErrorCode.STORAGE_ERROR,
      "Invalid stored file key",
      HttpStatus.BAD_REQUEST,
    );
  }
  return fileKey;
}

function storageError(
  operation: string,
  status: HttpStatus = HttpStatus.BAD_GATEWAY,
  upstreamStatus?: number,
): AppException {
  return new AppException(
    ErrorCode.STORAGE_ERROR,
    "File storage operation failed. Please retry shortly.",
    status,
    { operation, ...(upstreamStatus ? { upstreamStatus } : {}) },
  );
}

@Injectable()
export class LocalDiskStorageService implements StorageService {
  readonly supportsDirectUpload = false;
  private readonly logger = new Logger(LocalDiskStorageService.name);
  private readonly storageDir: string;

  constructor(config: ConfigService | LocalStorageConfig) {
    const maybeConfigService = config as Partial<ConfigService>;
    const storagePath =
      typeof maybeConfigService.get === "function"
        ? maybeConfigService.get<string>("STORAGE_PATH")
        : (config as LocalStorageConfig).storagePath;
    this.storageDir = path.resolve(storagePath || "./data/files");
    void this.init();
  }

  private async init() {
    try {
      await fs.mkdir(this.storageDir, { recursive: true });
    } catch {
      this.logger.error("Failed to create local storage directory");
    }
  }

  getFilePath(fileKey: string): string {
    assertSafeFileKey(fileKey);
    // Keys generated by save() are flat; basename keeps legacy keys safe.
    const safeKey = path.basename(fileKey);
    return path.join(this.storageDir, safeKey);
  }

  async save(
    buffer: Buffer,
    extension = ".pdf",
  ): Promise<{ fileKey: string; sizeBytes: number }> {
    try {
      await fs.mkdir(this.storageDir, { recursive: true });
      const fileKey = generateFileKey(extension);
      await fs.writeFile(this.getFilePath(fileKey), buffer);
      return { fileKey, sizeBytes: buffer.length };
    } catch (err) {
      if (err instanceof AppException) throw err;
      this.logger.error("Local storage save failed");
      throw storageError("save");
    }
  }

  async get(fileKey: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.getFilePath(fileKey));
    } catch (err: any) {
      if (err instanceof AppException) throw err;
      if (err?.code === "ENOENT") {
        throw new AppException(
          ErrorCode.STORAGE_ERROR,
          "Stored file not found",
          HttpStatus.NOT_FOUND,
          { operation: "get" },
        );
      }
      this.logger.error("Local storage read failed");
      throw storageError("get");
    }
  }

  async delete(fileKey: string): Promise<void> {
    try {
      await fs.unlink(this.getFilePath(fileKey));
    } catch (err: any) {
      if (err instanceof AppException) throw err;
      if (err?.code === "ENOENT") return;
      this.logger.warn("Local storage delete failed");
      throw storageError("delete");
    }
  }

  async exists(fileKey: string): Promise<boolean> {
    try {
      await fs.access(this.getFilePath(fileKey));
      return true;
    } catch (err) {
      if (err instanceof AppException) throw err;
      return false;
    }
  }
}

export type FetchFn = typeof fetch;

export interface SupabaseStorageOptions extends SupabaseStorageConfig {
  fetchFn?: FetchFn;
  timeoutMs?: number;
}

/**
 * Private Supabase Storage bucket accessed over the Storage REST API with
 * the server-only service role key. Objects are never public. Converted
 * PDFs are only read through this API process. Originals may be written by
 * a browser through a short-lived signed URL scoped to one generated
 * staging key; the service role key itself is never handed out.
 */
@Injectable()
export class SupabaseStorageService implements StorageService {
  readonly supportsDirectUpload = true;
  private readonly logger = new Logger(SupabaseStorageService.name);
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly bucket: string;
  private readonly stagingBucket: string;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;

  constructor(options: SupabaseStorageOptions) {
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, "");
    this.serviceRoleKey = options.serviceRoleKey;
    this.bucket = options.bucket;
    this.stagingBucket =
      options.stagingBucket || DEFAULT_SUPABASE_STAGING_BUCKET;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  getFilePath(fileKey: string): string {
    // Remote objects have no local path; the key is the identifier.
    return assertSafeFileKey(fileKey);
  }

  private objectUrl(
    fileKey: string,
    authenticated = false,
    bucket = this.bucket,
  ): string {
    const encodedKey = assertSafeFileKey(fileKey)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const prefix = authenticated
      ? "/storage/v1/object/authenticated"
      : "/storage/v1/object";
    return `${this.baseUrl}${prefix}/${encodeURIComponent(bucket)}/${encodedKey}`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    // New Supabase secret keys (sb_secret_...) are not JWTs and must be sent
    // only as apikey. Legacy service-role JWTs use both headers.
    const authHeaders: Record<string, string> =
      this.serviceRoleKey.startsWith("sb_secret_")
      ? { apikey: this.serviceRoleKey }
      : {
          Authorization: `Bearer ${this.serviceRoleKey}`,
          apikey: this.serviceRoleKey,
        };
    return { ...authHeaders, ...extra };
  }

  private async request(
    operation: string,
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Deliberately do not log or rethrow the underlying error: it may
      // contain request details. Operation name is enough to debug.
      this.logger.error(`Supabase storage ${operation} request failed`);
      throw storageError(operation, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return response;
  }

  private async failForStatus(
    operation: string,
    response: Response,
  ): Promise<never> {
    // Drain the body without logging it; upstream bodies are not trusted
    // to be free of sensitive detail.
    await response.arrayBuffer().catch(() => undefined);
    this.logger.error(
      `Supabase storage ${operation} failed with status ${response.status}`,
    );
    if (response.status === 404) {
      throw new AppException(
        ErrorCode.STORAGE_ERROR,
        "Stored file not found",
        HttpStatus.NOT_FOUND,
        { operation, upstreamStatus: 404 },
      );
    }
    throw storageError(operation, HttpStatus.BAD_GATEWAY, response.status);
  }

  async save(
    buffer: Buffer,
    extension = ".pdf",
  ): Promise<{ fileKey: string; sizeBytes: number }> {
    const fileKey = generateFileKey(extension);
    const response = await this.request("save", this.objectUrl(fileKey), {
      method: "POST",
      headers: this.headers({
        "Content-Type": fileKey.endsWith(".pdf")
          ? "application/pdf"
          : "application/octet-stream",
        "x-upsert": "false",
      }),
      body: new Uint8Array(buffer),
    });
    if (!response.ok) {
      await this.failForStatus("save", response);
    }
    await response.arrayBuffer().catch(() => undefined);
    return { fileKey, sizeBytes: buffer.length };
  }

  async get(fileKey: string): Promise<Buffer> {
    const response = await this.request("get", this.objectUrl(fileKey, true), {
      method: "GET",
      headers: this.headers(),
    });
    if (!response.ok) {
      await this.failForStatus("get", response);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async createStagingUpload(
    stagingKey: string,
  ): Promise<{ uploadUrl: string; expiresInSeconds: number }> {
    const encodedKey = assertSafeFileKey(stagingKey)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const signUrl = `${this.baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(this.stagingBucket)}/${encodedKey}`;
    // Official REST form has no body. Replacement is not allowed, so do not
    // send x-upsert at creation time or on the browser PUT.
    const response = await this.request("createStagingUpload", signUrl, {
      method: "POST",
      headers: this.headers(),
    });
    if (!response.ok) {
      await this.failForStatus("createStagingUpload", response);
    }
    let payload: any;
    try {
      payload = await response.json();
    } catch {
      throw storageError("createStagingUpload", HttpStatus.BAD_GATEWAY);
    }
    const signedValue =
      typeof payload?.url === "string"
        ? payload.url
        : typeof payload?.signedUrl === "string"
          ? payload.signedUrl
          : typeof payload?.signedURL === "string"
            ? payload.signedURL
            : "";
    let token =
      typeof payload?.token === "string" ? payload.token.trim() : "";
    if (!token && signedValue) {
      try {
        token =
          new URL(signedValue, `${this.baseUrl}/storage/v1/`).searchParams.get(
            "token",
          ) || "";
      } catch {
        token = "";
      }
    }
    if (!token) {
      throw storageError("createStagingUpload", HttpStatus.BAD_GATEWAY);
    }
    // Build the PUT URL from the known bucket and generated key instead of
    // trusting a returned path prefix. The token is a two-hour, one-object
    // capability; the database session still expires after 30 minutes.
    const uploadUrl = `${signUrl}?token=${encodeURIComponent(token)}`;
    return { uploadUrl, expiresInSeconds: 2 * 60 * 60 };
  }

  async downloadStaging(
    stagingKey: string,
    maxBytes: number,
  ): Promise<Buffer> {
    const response = await this.request(
      "downloadStaging",
      this.objectUrl(stagingKey, true, this.stagingBucket),
      { method: "GET", headers: this.headers() },
    );
    if (!response.ok) {
      await this.failForStatus("downloadStaging", response);
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppException(
        ErrorCode.FILE_TOO_LARGE,
        "Uploaded file exceeds the allowed size",
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    if (!response.body) {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) {
        throw new AppException(
          ErrorCode.FILE_TOO_LARGE,
          "Uploaded file exceeds the allowed size",
          HttpStatus.PAYLOAD_TOO_LARGE,
        );
      }
      return buffer;
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppException(
          ErrorCode.FILE_TOO_LARGE,
          "Uploaded file exceeds the allowed size",
          HttpStatus.PAYLOAD_TOO_LARGE,
        );
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  }

  async deleteStaging(stagingKey: string): Promise<void> {
    const response = await this.request(
      "deleteStaging",
      this.objectUrl(stagingKey, false, this.stagingBucket),
      { method: "DELETE", headers: this.headers() },
    );
    if (response.status === 404) {
      await response.arrayBuffer().catch(() => undefined);
      return;
    }
    if (!response.ok) {
      await this.failForStatus("deleteStaging", response);
    }
    await response.arrayBuffer().catch(() => undefined);
  }

  async delete(fileKey: string): Promise<void> {
    const response = await this.request("delete", this.objectUrl(fileKey), {
      method: "DELETE",
      headers: this.headers(),
    });
    if (response.status === 404) {
      // Deleting an already-missing object is a no-op, matching local disk.
      await response.arrayBuffer().catch(() => undefined);
      return;
    }
    if (!response.ok) {
      await this.failForStatus("delete", response);
    }
    await response.arrayBuffer().catch(() => undefined);
  }

  async exists(fileKey: string): Promise<boolean> {
    const encodedKey = assertSafeFileKey(fileKey)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    const url = `${this.baseUrl}/storage/v1/object/info/${encodeURIComponent(this.bucket)}/${encodedKey}`;
    const response = await this.request("exists", url, {
      method: "GET",
      headers: this.headers(),
    });
    if (response.status === 404) {
      await response.arrayBuffer().catch(() => undefined);
      return false;
    }
    if (!response.ok) {
      await this.failForStatus("exists", response);
    }
    await response.arrayBuffer().catch(() => undefined);
    return true;
  }
}

/**
 * Builds the storage service for the resolved configuration. Used by the
 * Nest module factory and by tests.
 */
export function createStorageService(
  env: Record<string, string | undefined>,
  fetchFn?: FetchFn,
): StorageService {
  const config = resolveStorageConfig(env);
  if (config.driver === "supabase") {
    return new SupabaseStorageService({ ...config, fetchFn });
  }
  return new LocalDiskStorageService(config);
}
