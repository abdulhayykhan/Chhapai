import { describe, it, expect } from "vitest";
import {
  normalizeApiServerUrl,
  validateApiFetchRequest,
  validateExternalUrl,
  validatePrintParams,
  validateStoreKey,
  validateStoreValue,
} from "../src/shared/validation";
import { formatTokenLabel } from "../src/renderer/lib/tokenLabel";

describe("normalizeApiServerUrl", () => {
  it("normalizes hosted URLs to the /api/v1 base", () => {
    expect(normalizeApiServerUrl("https://api.example.pk")).toBe(
      "https://api.example.pk/api/v1",
    );
    expect(normalizeApiServerUrl("api.example.pk/")).toBe(
      "https://api.example.pk/api/v1",
    );
    expect(normalizeApiServerUrl("https://api.example.pk/api/v1/")).toBe(
      "https://api.example.pk/api/v1",
    );
    expect(normalizeApiServerUrl("https://example.pk/chhapai")).toBe(
      "https://example.pk/chhapai/api/v1",
    );
    expect(normalizeApiServerUrl("https://api.example.pk:8443/api")).toBe(
      "https://api.example.pk:8443/api/v1",
    );
  });

  it("allows http only for loopback (local fallback / development)", () => {
    expect(normalizeApiServerUrl("http://localhost:3001")).toBe(
      "http://localhost:3001/api/v1",
    );
    expect(normalizeApiServerUrl("127.0.0.1:3001")).toBe(
      "http://127.0.0.1:3001/api/v1",
    );
    expect(normalizeApiServerUrl("http://api.example.pk")).toBeNull();
  });

  it("rejects credentials, queries, fragments and non-http schemes", () => {
    expect(normalizeApiServerUrl("https://user:pass@api.example.pk")).toBeNull();
    expect(normalizeApiServerUrl("https://api.example.pk?x=1")).toBeNull();
    expect(normalizeApiServerUrl("https://api.example.pk#frag")).toBeNull();
    expect(normalizeApiServerUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeApiServerUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeApiServerUrl("")).toBeNull();
    expect(normalizeApiServerUrl("not a url")).toBeNull();
    expect(normalizeApiServerUrl(42)).toBeNull();
  });
});

describe("validateApiFetchRequest", () => {
  const configured = "https://api.example.pk/api/v1";

  it("allows requests to the configured origin under the API base", () => {
    const result = validateApiFetchRequest(
      {
        url: "https://api.example.pk/api/v1/admin/jobs?page=1",
        options: {
          method: "GET",
          headers: { Authorization: "Bearer token" },
        },
      },
      configured,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.method).toBe("GET");
      expect(result.value.headers.authorization).toBe("Bearer token");
      expect(result.value.responseType).toBe("json");
    }
  });

  it("allows the health endpoint and loopback development origins", () => {
    expect(
      validateApiFetchRequest({ url: "https://api.example.pk/health" }, configured).ok,
    ).toBe(true);
    expect(
      validateApiFetchRequest(
        { url: "http://localhost:3001/api/v1/admin/jobs" },
        configured,
      ).ok,
    ).toBe(true);
    // But credentials never go to a non-configured origin, loopback or not.
    expect(
      validateApiFetchRequest(
        { url: "http://localhost:3001/api/v1/auth/login", options: { method: "POST", body: "{}" } },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        {
          url: "http://localhost:3001/api/v1/admin/jobs",
          options: { headers: { Authorization: "Bearer token" } },
        },
        configured,
      ).ok,
    ).toBe(false);
    // Local fallback: loopback is the configured origin, so login works.
    expect(
      validateApiFetchRequest(
        { url: "http://localhost:3001/api/v1/auth/login", options: { method: "POST", body: "{}" } },
        "http://localhost:3001/api/v1",
      ).ok,
    ).toBe(true);
    expect(
      validateApiFetchRequest({ url: "http://127.0.0.1:3001/health" }, null).ok,
    ).toBe(true);
  });

  it("rejects arbitrary origins, paths outside the API base and credentials", () => {
    const rejected = [
      "https://evil.example.com/api/v1/admin/jobs",
      "https://api.example.pk.evil.com/api/v1/admin/jobs",
      "https://api.example.pk/admin/jobs",
      "https://api.example.pk/api/v1/../secret",
      "https://user:pass@api.example.pk/api/v1/admin/jobs",
      "http://api.example.pk/api/v1/admin/jobs",
      "file:///etc/passwd",
      "https://api.example.pk/api/v1/admin/jobs#frag",
    ];
    for (const url of rejected) {
      expect(validateApiFetchRequest({ url }, configured).ok, url).toBe(false);
    }
  });

  it("rejects disallowed methods, headers and oversized bodies", () => {
    expect(
      validateApiFetchRequest(
        { url: `${configured}/admin/jobs`, options: { method: "TRACE" } },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        {
          url: `${configured}/admin/jobs`,
          options: { headers: { Cookie: "session=1" } },
        },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        {
          url: `${configured}/admin/jobs`,
          options: { headers: { Host: "evil.example.com" } },
        },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        {
          url: `${configured}/auth/login`,
          options: { method: "POST", body: "x".repeat(300 * 1024) },
        },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        { url: `${configured}/admin/jobs`, options: { body: "{}" } },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        { url: `${configured}/admin/jobs`, options: { responseType: "blob" } },
        configured,
      ).ok,
    ).toBe(false);
    expect(
      validateApiFetchRequest(
        { url: `${configured}/admin/jobs`, options: { credentials: "include" } },
        configured,
      ).ok,
    ).toBe(false);
  });

  it("accepts binary response type for file/QR downloads", () => {
    const result = validateApiFetchRequest(
      {
        url: `${configured}/admin/jobs/1/file`,
        options: { responseType: "binary", headers: { authorization: "Bearer t" } },
      },
      configured,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.responseType).toBe("binary");
  });
});

describe("store allowlist", () => {
  it("only allows known keys with typed values", () => {
    expect(validateStoreKey("server_url").ok).toBe(true);
    expect(validateStoreKey("refresh_token").ok).toBe(true);
    expect(validateStoreKey("sound_enabled").ok).toBe(true);
    expect(validateStoreKey("__proto__").ok).toBe(false);
    expect(validateStoreKey("jwt_secret").ok).toBe(false);
    expect(validateStoreKey(123).ok).toBe(false);

    expect(validateStoreValue("sound_enabled", true).ok).toBe(true);
    expect(validateStoreValue("sound_enabled", "yes").ok).toBe(false);
    expect(validateStoreValue("user_role", "OWNER").ok).toBe(true);
    expect(validateStoreValue("user_role", "ADMIN").ok).toBe(false);
    expect(validateStoreValue("refresh_token", "abc").ok).toBe(true);
    expect(validateStoreValue("refresh_token", "").ok).toBe(false);
    expect(validateStoreValue("refresh_token", "x".repeat(9000)).ok).toBe(false);
  });

  it("canonicalizes server_url values and rejects insecure ones", () => {
    const ok = validateStoreValue("server_url", "api.example.pk");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toBe("https://api.example.pk/api/v1");
    expect(validateStoreValue("server_url", "http://api.example.pk").ok).toBe(false);
  });
});

describe("validatePrintParams", () => {
  const fileData = new Uint8Array([37, 80, 68, 70]).buffer;

  it("accepts valid print parameters", () => {
    const result = validatePrintParams({
      fileData,
      copies: 2,
      pages: "1-3,5",
      duplex: true,
      monochrome: false,
      paperSize: "A3",
      printer: "HP LaserJet Pro",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.copies).toBe(2);
      expect(result.value.paperSize).toBe("A3");
      expect(result.value.fileData.byteLength).toBe(4);
    }
  });

  it("rejects invalid copies, pages, paper sizes and printer names", () => {
    const base = { fileData, copies: 1, duplex: false, monochrome: true };
    expect(validatePrintParams({ ...base, copies: 0 }).ok).toBe(false);
    expect(validatePrintParams({ ...base, copies: 101 }).ok).toBe(false);
    expect(validatePrintParams({ ...base, copies: 1.5 }).ok).toBe(false);
    expect(validatePrintParams({ ...base, pages: "1-3; rm -rf" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, pages: "5-2" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, pages: "0" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, paperSize: "A5" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, printer: "HP\nmalicious" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, printer: "x".repeat(300) }).ok).toBe(false);
    expect(validatePrintParams({ ...base, duplex: "yes" }).ok).toBe(false);
    expect(validatePrintParams({ ...base, shell: "calc" }).ok).toBe(false);
  });

  it("rejects empty or wrong-typed file data", () => {
    expect(validatePrintParams({ fileData: new ArrayBuffer(0), copies: 1 }).ok).toBe(false);
    expect(validatePrintParams({ fileData: "JVBERi0=", copies: 1 }).ok).toBe(false);
    expect(validatePrintParams(null).ok).toBe(false);
  });
});

describe("validateExternalUrl", () => {
  it("allows https only", () => {
    expect(validateExternalUrl("https://abdulhayykhan.dev").ok).toBe(true);
    expect(validateExternalUrl("http://abdulhayykhan.dev").ok).toBe(false);
    expect(validateExternalUrl("http://localhost:3000/docs").ok).toBe(false);
    expect(validateExternalUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateExternalUrl("https://user:pass@example.com").ok).toBe(false);
  });
});

describe("formatTokenLabel", () => {
  it("never doubles the hash", () => {
    expect(formatTokenLabel("#047")).toBe("#047");
    expect(formatTokenLabel("047")).toBe("#047");
    expect(formatTokenLabel("##047")).toBe("#047");
  });
});
