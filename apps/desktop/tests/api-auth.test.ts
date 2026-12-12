import { describe, it, expect, vi } from "vitest";

function makeJwt(expSecondsFromNow: number): string {
  const encode = (obj: object) =>
    btoa(JSON.stringify(obj))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${encode({ alg: "none" })}.${encode({
    sub: "user-1",
    exp: Math.floor(Date.now() / 1000) + expSecondsFromNow,
  })}.signature`;
}

interface Harness {
  api: typeof import("../src/renderer/lib/api");
  store: Map<string, any>;
  apiFetch: ReturnType<typeof vi.fn>;
}

async function loadApi(
  handler: (url: string, options: any) => any,
  initialStore: Record<string, any> = {},
): Promise<Harness> {
  vi.resetModules();
  const store = new Map<string, any>(Object.entries(initialStore));
  const apiFetch = vi.fn(async (url: string, options: any) =>
    handler(url, options),
  );
  (window as any).electronAPI = {
    apiFetch,
    getStore: vi.fn(async (key: string) => store.get(key) ?? null),
    setStore: vi.fn(async (key: string, value: any) => {
      store.set(key, value);
      return value;
    }),
    deleteStore: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  const api = await import("../src/renderer/lib/api");
  return { api, store, apiFetch };
}

const okJson = (data: any) => ({
  status: 200,
  ok: true,
  headers: {},
  data,
  text: JSON.stringify(data),
});
const unauthorized = {
  status: 401,
  ok: false,
  headers: {},
  data: { error: { code: "UNAUTHORIZED", message: "expired" } },
  text: "",
};

describe("configureServerUrl", () => {
  it("normalizes, persists, and clears the session when the URL changes", async () => {
    const { api, store } = await loadApi(() => okJson({}), {
      server_url: "https://old.example.pk/api/v1",
      refresh_token: "old-refresh",
      user_role: "OWNER",
    });
    await api.adminApi.init().catch(() => {});
    // init consumed the refresh attempt; restore a session to observe clearing
    store.set("refresh_token", "old-refresh");
    store.set("user_role", "OWNER");
    api.setAccessToken("old-access");

    const normalized = await api.configureServerUrl("api.new.example.pk");
    expect(normalized).toBe("https://api.new.example.pk/api/v1");
    expect(store.get("server_url")).toBe("https://api.new.example.pk/api/v1");
    expect(store.has("refresh_token")).toBe(false);
    expect(store.has("user_role")).toBe(false);
    expect(api.getAccessToken()).toBeNull();
  });

  it("keeps the session when the same URL is configured again", async () => {
    const { api, store } = await loadApi(
      (url) =>
        url.endsWith("/auth/refresh")
          ? okJson({ accessToken: makeJwt(3600), refreshToken: "r2" })
          : okJson({ id: "shop-1", name: "Shop" }),
      {
        server_url: "https://api.example.pk/api/v1",
        refresh_token: "r1",
        user_role: "OWNER",
      },
    );
    const init = await api.adminApi.init();
    expect(init.authenticated).toBe(true);
    expect(init.user?.role).toBe("OWNER");

    await api.configureServerUrl("https://api.example.pk");
    expect(store.get("refresh_token")).toBe("r2");
    expect(api.getAccessToken()).not.toBeNull();
  });

  it("rejects insecure or malformed URLs", async () => {
    const { api } = await loadApi(() => okJson({}));
    await expect(api.configureServerUrl("http://api.example.pk")).rejects.toThrow();
    await expect(api.configureServerUrl("not a url")).rejects.toThrow();
    await expect(
      api.configureServerUrl("https://user:pass@api.example.pk"),
    ).rejects.toThrow();
  });
});

describe("binary requests with 401 refresh-and-retry", () => {
  it("getFileBlob refreshes once and retries with the new token", async () => {
    const freshToken = makeJwt(3600);
    let fileCalls = 0;
    const { api, apiFetch, store } = await loadApi(
      (url, options) => {
        if (url.endsWith("/auth/refresh")) {
          return okJson({ accessToken: freshToken, refreshToken: "r2" });
        }
        if (url.endsWith("/file")) {
          fileCalls++;
          expect(options.responseType).toBe("binary");
          if (fileCalls === 1) return unauthorized;
          expect(options.headers.Authorization).toBe(`Bearer ${freshToken}`);
          return {
            status: 200,
            ok: true,
            headers: { "content-type": "application/pdf" },
            data: null,
            text: "",
            base64: btoa("%PDF-fake"),
            contentType: "application/pdf",
          };
        }
        return okJson({});
      },
      {
        server_url: "https://api.example.pk/api/v1",
        refresh_token: "r1",
      },
    );
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    api.setAccessToken(makeJwt(-60));

    const blob = await api.adminApi.getFileBlob("job-1");
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBe("%PDF-fake".length);
    expect(fileCalls).toBe(2);
    expect(
      apiFetch.mock.calls.filter(([url]) => url.endsWith("/auth/refresh")),
    ).toHaveLength(1);
  });

  it("getQrCode svg refreshes on 401 and retries once", async () => {
    let qrCalls = 0;
    const { api, store } = await loadApi(
      (url) => {
        if (url.endsWith("/auth/refresh")) {
          return okJson({ accessToken: makeJwt(3600), refreshToken: "r2" });
        }
        if (url.includes("/admin/qr")) {
          qrCalls++;
          if (qrCalls === 1) return unauthorized;
          return {
            status: 200,
            ok: true,
            headers: {},
            data: null,
            text: "<svg>qr</svg>",
          };
        }
        return okJson({});
      },
      { server_url: "https://api.example.pk/api/v1", refresh_token: "r1" },
    );
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    api.setAccessToken(makeJwt(-60));

    await expect(api.adminApi.getQrCode("svg")).resolves.toBe("<svg>qr</svg>");
    expect(qrCalls).toBe(2);
  });

  it("does not retry more than once when refresh succeeds but request still 401s", async () => {
    let fileCalls = 0;
    const { api, store } = await loadApi(
      (url) => {
        if (url.endsWith("/auth/refresh")) {
          return okJson({ accessToken: makeJwt(3600), refreshToken: "r2" });
        }
        fileCalls++;
        return unauthorized;
      },
      { server_url: "https://api.example.pk/api/v1", refresh_token: "r1" },
    );
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    api.setAccessToken(makeJwt(-60));

    await expect(api.adminApi.getFileBlob("job-1")).rejects.toThrow();
    expect(fileCalls).toBe(2);
  });
});

describe("ensureFreshAccessToken (socket reconnect)", () => {
  it("returns a fresh token without refreshing", async () => {
    const { api, apiFetch, store } = await loadApi(() => okJson({}), {
      server_url: "https://api.example.pk/api/v1",
      refresh_token: "r1",
    });
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    const token = makeJwt(3600);
    api.setAccessToken(token);

    await expect(api.ensureFreshAccessToken()).resolves.toBe(token);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("refreshes an expired token before reconnect", async () => {
    const fresh = makeJwt(3600);
    const { api, store } = await loadApi(
      (url) =>
        url.endsWith("/auth/refresh")
          ? okJson({ accessToken: fresh, refreshToken: "r2" })
          : okJson({}),
      { server_url: "https://api.example.pk/api/v1", refresh_token: "r1" },
    );
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    api.setAccessToken(makeJwt(-10));

    await expect(api.ensureFreshAccessToken()).resolves.toBe(fresh);
  });

  it("returns null when the session cannot be refreshed (no stale loop)", async () => {
    const { api, store } = await loadApi(() => unauthorized, {
      server_url: "https://api.example.pk/api/v1",
      refresh_token: "revoked",
    });
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    api.setAccessToken(makeJwt(-10));

    await expect(api.ensureFreshAccessToken()).resolves.toBeNull();
    expect(store.has("refresh_token")).toBe(false);
    expect(api.getAccessToken()).toBeNull();
  });
});

describe("checkServerConnection", () => {
  it("reports ok, degraded, unreachable and invalid-url honestly", async () => {
    const okHarness = await loadApi((url) => {
      expect(url).toBe("https://api.example.pk/health");
      return okJson({ status: "ok", db: "ok" });
    });
    await expect(
      okHarness.api.checkServerConnection("api.example.pk"),
    ).resolves.toMatchObject({ state: "ok" });
    expect(okHarness.store.get("server_url")).toBe(
      "https://api.example.pk/api/v1",
    );

    const degraded = await loadApi(() =>
      okJson({ status: "degraded", db: "disconnected" }),
    );
    await expect(
      degraded.api.checkServerConnection("https://api.example.pk"),
    ).resolves.toMatchObject({ state: "degraded" });

    const down = await loadApi(() => ({
      status: 0,
      ok: false,
      headers: {},
      data: null,
      text: "refused",
      error: "refused",
    }));
    await expect(
      down.api.checkServerConnection("https://api.example.pk"),
    ).resolves.toMatchObject({ state: "unreachable" });

    await expect(
      down.api.checkServerConnection("http://api.example.pk"),
    ).resolves.toMatchObject({ state: "invalid-url" });
  });
});

describe("changePassword", () => {
  it("clears the local session after success because refresh tokens are revoked", async () => {
    const { api, store } = await loadApi(
      (url, options) => {
        if (url.endsWith("/auth/change-password")) {
          expect(JSON.parse(options.body)).toEqual({
            oldPassword: "old-password",
            newPassword: "new-password-1",
          });
          return okJson({ ok: true });
        }
        return okJson({});
      },
      {
        server_url: "https://api.example.pk/api/v1",
        refresh_token: "r1",
        user_role: "OWNER",
      },
    );
    await api.configureServerUrl("https://api.example.pk");
    store.set("refresh_token", "r1");
    store.set("user_role", "OWNER");
    api.setAccessToken(makeJwt(3600));

    await api.adminApi.changePassword("old-password", "new-password-1");
    expect(api.getAccessToken()).toBeNull();
    expect(store.has("refresh_token")).toBe(false);
    expect(store.has("user_role")).toBe(false);
  });
});

describe("login", () => {
  it("persists refresh token and role", async () => {
    const { api, store } = await loadApi((url) => {
      if (url.endsWith("/auth/login")) {
        return okJson({
          accessToken: makeJwt(3600),
          refreshToken: "r1",
          user: { id: "u1", shopId: "s1", email: "a@b.pk", name: "Owner", role: "OWNER" },
        });
      }
      return okJson({});
    });
    const res = await api.adminApi.login(
      "a@b.pk",
      "password-123",
      "api.example.pk",
    );
    expect(res.user.role).toBe("OWNER");
    expect(store.get("server_url")).toBe("https://api.example.pk/api/v1");
    expect(store.get("refresh_token")).toBe("r1");
    expect(store.get("user_role")).toBe("OWNER");
  });
});
