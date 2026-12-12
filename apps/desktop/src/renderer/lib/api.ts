import { storage } from "./storage";
import { PrintJobDto, Shop, AdminUser, DailyReportDto } from "../types";
import {
  LOCAL_FALLBACK_API_URL,
  isLoopbackApiUrl,
  normalizeApiServerUrl,
} from "../../shared/validation";

// Production architecture: this counter app talks to a configurable hosted
// API. The embedded API on localhost is a local/single-PC fallback only.
let currentServerUrl = LOCAL_FALLBACK_API_URL;
let hasConfiguredServerUrl = false;
let currentAccessToken: string | null = null;

type ServerUrlChangeHandler = (serverUrl: string) => void;
const serverUrlChangeHandlers: ServerUrlChangeHandler[] = [];

export function onServerUrlChange(handler: ServerUrlChangeHandler): () => void {
  serverUrlChangeHandlers.push(handler);
  return () => {
    const index = serverUrlChangeHandlers.indexOf(handler);
    if (index >= 0) serverUrlChangeHandlers.splice(index, 1);
  };
}

export function getServerUrl(): string {
  return currentServerUrl;
}

export function isServerUrlConfigured(): boolean {
  return hasConfiguredServerUrl;
}

export function isLocalFallbackMode(): boolean {
  return hasConfiguredServerUrl && isLoopbackApiUrl(currentServerUrl);
}

/**
 * Validate, normalize and persist the API server URL. When the URL changes,
 * the previous session (access token, stored refresh token, role) is
 * cleared and listeners (e.g. the socket) are told to disconnect, so tokens
 * for one server are never sent to another. Throws on an invalid URL.
 */
export async function configureServerUrl(url: string): Promise<string> {
  const normalized = normalizeApiServerUrl(url);
  if (!normalized) {
    throw new Error(
      "Server URL durust nahi hai. Hosted API ke liye https:// wala address likhein, ya local fallback ke liye http://localhost:3001 istemal karein.",
    );
  }

  const changed = !hasConfiguredServerUrl || normalized !== currentServerUrl;
  currentServerUrl = normalized;
  hasConfiguredServerUrl = true;
  // Persist first: the main process pins api:fetch to the stored origin,
  // and clears stored credentials itself when the URL changes.
  await storage.set("server_url", normalized);

  if (changed) {
    currentAccessToken = null;
    await storage.delete("refresh_token");
    await storage.delete("user_role");
    serverUrlChangeHandlers.forEach((handler) => handler(normalized));
  }
  return normalized;
}

/** Synchronous variant kept for callers that cannot await; prefer configureServerUrl. */
export function setServerUrl(url: string): void {
  void configureServerUrl(url);
}

export function getAccessToken(): string | null {
  return currentAccessToken;
}

export function setAccessToken(token: string | null): void {
  currentAccessToken = token;
}

interface RawResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  data: any;
  text: string;
  base64?: string;
  contentType?: string;
  error?: string;
  code?: string;
}

function electronApi(): any | null {
  if (typeof window !== "undefined" && (window as any).electronAPI?.apiFetch) {
    return (window as any).electronAPI;
  }
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * One HTTP call to the configured API. In Electron this goes through the
 * main-process api:fetch IPC (origin-pinned, binary-safe via base64);
 * in a plain browser it falls back to fetch with the same response shape.
 */
async function rawRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    responseType?: "json" | "text" | "binary";
  } = {},
): Promise<RawResponse> {
  const api = electronApi();
  if (api) {
    return api.apiFetch(url, options);
  }

  const res = await fetch(url, {
    method: options.method || "GET",
    headers: options.headers,
    body: options.body,
  });
  const headers = Object.fromEntries(res.headers.entries());
  if (options.responseType === "binary") {
    const buffer = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      ok: res.ok,
      headers,
      data: null,
      text: "",
      base64: bytesToBase64(buffer),
      contentType: headers["content-type"] || "application/octet-stream",
    };
  }
  const text = await res.text();
  let data: any = null;
  if (options.responseType !== "text") {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, ok: res.ok, headers, data, text };
}

function toApiError(res: RawResponse): Error {
  const errorJson =
    res.data && typeof res.data === "object" ? res.data : null;
  const msg =
    errorJson?.error?.message ||
    errorJson?.message ||
    (res.status === 0
      ? res.error ||
        "Server se rabta nahi ho saka. Hosted API URL check karein, ya local fallback mode me embedded server ki halat dekhein."
      : `HTTP Error ${res.status}`);
  const code =
    errorJson?.error?.code ||
    res.code ||
    (res.status === 0 ? "CONNECTION_REFUSED" : "UNKNOWN_ERROR");
  const err = new Error(msg);
  (err as any).code = code;
  (err as any).status = res.status;
  return err;
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * Refresh the access token using the stored refresh token. Concurrent
 * callers share one in-flight refresh so token rotation cannot race.
 */
export function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = await storage.get<string>("refresh_token");
    if (!refreshToken) return false;

    try {
      const res = await rawRequest(`${currentServerUrl}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok || !res.data?.accessToken) {
        await clearLocalSession();
        return false;
      }
      currentAccessToken = res.data.accessToken;
      if (res.data.refreshToken) {
        await storage.set("refresh_token", res.data.refreshToken);
      }
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function clearLocalSession(): Promise<void> {
  currentAccessToken = null;
  await storage.delete("refresh_token");
  await storage.delete("user_role");
}

/** Decode a JWT expiry (seconds since epoch) without verifying it. */
export function decodeJwtExpiry(token: string | null): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload.padEnd(
      payload.length + ((4 - (payload.length % 4)) % 4),
      "=",
    );
    const decoded = JSON.parse(atob(padded));
    return typeof decoded.exp === "number" ? decoded.exp : null;
  } catch {
    return null;
  }
}

/**
 * Make sure the access token is fresh before a socket (re)connect.
 * Returns the token to use, or null when the session cannot be refreshed
 * (caller should stop reconnecting instead of looping on a stale token).
 */
export async function ensureFreshAccessToken(
  skewSeconds = 60,
): Promise<string | null> {
  const expiry = decodeJwtExpiry(currentAccessToken);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (currentAccessToken && expiry !== null && expiry - skewSeconds > nowSeconds) {
    return currentAccessToken;
  }
  const refreshed = await refreshAccessToken();
  if (!refreshed) return null;
  const newExpiry = decodeJwtExpiry(currentAccessToken);
  if (!currentAccessToken || (newExpiry !== null && newExpiry <= nowSeconds)) {
    return null;
  }
  return currentAccessToken;
}

interface RequestOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  responseType?: "json" | "text" | "binary";
}

/**
 * Authenticated request with one refresh-and-retry on 401. Used for JSON,
 * text and binary (file preview / QR) responses alike.
 */
async function requestRaw(
  path: string,
  options: RequestOptions = {},
  retryOn401 = true,
): Promise<RawResponse> {
  const headers: Record<string, string> = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...options.headers,
  };
  if (currentAccessToken) {
    headers["Authorization"] = `Bearer ${currentAccessToken}`;
  }

  const res = await rawRequest(`${currentServerUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body,
    responseType: options.responseType || "json",
  });

  if (res.status === 401 && retryOn401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return requestRaw(path, options, false);
    }
  }
  return res;
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
  retryOn401 = true,
): Promise<T> {
  const res = await requestRaw(path, options, retryOn401);
  if (!res.ok) throw toApiError(res);
  return res.data as T;
}

export interface ServerConnectionStatus {
  state: "ok" | "degraded" | "unreachable" | "invalid-url";
  message: string;
  serverUrl?: string;
}

/**
 * Check the health endpoint of the given (or current) API URL. The URL is
 * configured/persisted first so the main process allows the origin; that
 * also means a changed URL clears any previous session.
 */
export async function checkServerConnection(
  url?: string,
): Promise<ServerConnectionStatus> {
  let serverUrl = currentServerUrl;
  if (url !== undefined) {
    const normalized = normalizeApiServerUrl(url);
    if (!normalized) {
      return {
        state: "invalid-url",
        message:
          "Server URL durust nahi hai. Hosted API ke liye https:// wala address likhein.",
      };
    }
    serverUrl = await configureServerUrl(normalized);
  }

  const healthUrl = `${serverUrl.replace(/\/api\/v1$/, "")}/health`;
  try {
    const res = await rawRequest(healthUrl, { method: "GET" });
    if (res.ok && res.data?.status === "ok") {
      return {
        state: "ok",
        message: isLoopbackApiUrl(serverUrl)
          ? "Local fallback server chal raha hai (sirf isi PC ke liye)."
          : "Hosted API se rabta ho gaya hai.",
        serverUrl,
      };
    }
    if (res.ok) {
      return {
        state: "degraded",
        message:
          "Server jawab de raha hai lekin uski halat degraded hai (database check karein).",
        serverUrl,
      };
    }
    return {
      state: "unreachable",
      message: `Server ne HTTP ${res.status} jawab diya. URL check karein.`,
      serverUrl,
    };
  } catch {
    return {
      state: "unreachable",
      message: "Server se rabta nahi ho saka. URL aur internet check karein.",
      serverUrl,
    };
  }
}

export const adminApi = {
  async init(): Promise<{ authenticated: boolean; user?: AdminUser }> {
    const savedUrl = await storage.get<string>("server_url");
    if (savedUrl && normalizeApiServerUrl(savedUrl)) {
      // Restore without treating it as a change: set state, then persist
      // the canonical form. configureServerUrl would clear the session
      // because hasConfiguredServerUrl starts false.
      currentServerUrl = normalizeApiServerUrl(savedUrl)!;
      hasConfiguredServerUrl = true;
      await storage.set("server_url", currentServerUrl);
    } else if (savedUrl) {
      await storage.delete("server_url");
      await clearLocalSession();
      return { authenticated: false };
    } else {
      return { authenticated: false };
    }

    const refreshed = await refreshAccessToken();
    if (refreshed) {
      try {
        const settings = await adminApi.getSettings();
        const storedRole = await storage.get<string>("user_role");
        return {
          authenticated: true,
          user: {
            shopId: settings.id,
            email: "",
            name: settings.name,
            // Least privilege when the role is unknown; the server remains
            // the authority for owner-only settings.
            role: storedRole === "OWNER" ? "OWNER" : "STAFF",
            id: "",
          },
        };
      } catch {
        return { authenticated: false };
      }
    }
    return { authenticated: false };
  },

  async login(
    email: string,
    password: string,
    serverUrl?: string,
  ): Promise<{ user: AdminUser; accessToken: string }> {
    if (serverUrl) {
      await configureServerUrl(serverUrl);
    }
    const data = await request<{
      accessToken: string;
      refreshToken: string;
      user: AdminUser;
    }>(
      "/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ email, password }),
      },
      false,
    );

    currentAccessToken = data.accessToken;
    await storage.set("refresh_token", data.refreshToken);
    if (data.user?.role === "OWNER" || data.user?.role === "STAFF") {
      await storage.set("user_role", data.user.role);
    }
    return data;
  },

  async logout(): Promise<void> {
    const refreshToken = await storage.get<string>("refresh_token");
    if (refreshToken) {
      try {
        await request(
          "/auth/logout",
          {
            method: "POST",
            body: JSON.stringify({ refreshToken }),
          },
          false,
        );
      } catch {}
    }
    await clearLocalSession();
  },

  /**
   * Change the account password. The API revokes every refresh token on
   * success, so the local session is cleared and the user must log in
   * again with the new password.
   */
  async changePassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    await request(
      "/auth/change-password",
      {
        method: "POST",
        body: JSON.stringify({ oldPassword, newPassword }),
      },
      true,
    );
    await clearLocalSession();
  },

  async getJobs(params?: {
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ data: PrintJobDto[]; meta: { total: number } }> {
    const q = new URLSearchParams();
    if (params?.status) q.set("status", params.status);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    const qs = q.toString() ? `?${q.toString()}` : "";
    return request<{ data: PrintJobDto[]; meta: { total: number } }>(
      `/admin/jobs${qs}`,
    );
  },

  async getBacklog(): Promise<PrintJobDto[]> {
    return request<PrintJobDto[]>("/admin/jobs/backlog");
  },

  async getJob(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(`/admin/jobs/${encodeURIComponent(id)}`);
  },

  async approveJob(
    id: string,
    options?: { finalAmount?: number; markPaid?: boolean },
  ): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(options || {}),
      },
    );
  },

  async rejectJob(id: string, reason: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/reject`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      },
    );
  },

  async cancelJob(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/cancel`,
      {
        method: "POST",
      },
    );
  },

  async retryJob(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/retry`,
      {
        method: "POST",
      },
    );
  },

  async markPaid(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/mark-paid`,
      {
        method: "POST",
      },
    );
  },

  async claimJob(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/claim`,
      {
        method: "POST",
      },
    );
  },

  async completeJob(id: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/complete`,
      {
        method: "POST",
      },
    );
  },

  async failJob(id: string, reason: string): Promise<PrintJobDto> {
    return request<PrintJobDto>(
      `/admin/jobs/${encodeURIComponent(id)}/fail`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      },
    );
  },

  async getSettings(): Promise<Shop> {
    return request<Shop>("/admin/settings");
  },

  async updateSettings(body: Partial<Shop>): Promise<Shop> {
    return request<Shop>("/admin/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  async getDailyReport(date: string): Promise<DailyReportDto> {
    return request<DailyReportDto>(
      `/admin/reports/daily?date=${encodeURIComponent(date)}`,
    );
  },

  async getQrCode(format: "png" | "svg" = "png"): Promise<string> {
    const res = await requestRaw(`/admin/qr?format=${format}`, {
      responseType: format === "svg" ? "text" : "binary",
    });
    if (!res.ok) throw toApiError(res);
    if (format === "svg") {
      return res.text;
    }
    if (!res.base64) throw new Error("Failed to load QR");
    const blob = new Blob([base64ToBytes(res.base64)], {
      type: res.contentType || "image/png",
    });
    return URL.createObjectURL(blob);
  },

  async getFileBlob(jobId: string): Promise<Blob> {
    const res = await requestRaw(
      `/admin/jobs/${encodeURIComponent(jobId)}/file`,
      { responseType: "binary" },
    );
    if (!res.ok) throw toApiError(res);
    if (!res.base64) throw new Error("File download failed");
    return new Blob([base64ToBytes(res.base64)], {
      type: res.contentType || "application/pdf",
    });
  },
};
