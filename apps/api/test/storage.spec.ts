import { describe, it, expect, vi } from "vitest";
import { ErrorCode } from "@chhapai/shared";
import {
  createStorageService,
  LocalDiskStorageService,
  resolveStorageConfig,
  SupabaseStorageService,
} from "../src/storage/storage.service.js";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

const SERVICE_KEY = "test-service-role-key-value";

describe("resolveStorageConfig", () => {
  it("defaults to local disk outside production", () => {
    expect(resolveStorageConfig({})).toEqual({
      driver: "local",
      storagePath: "./data/files",
    });
    expect(
      resolveStorageConfig({ NODE_ENV: "development", STORAGE_PATH: "/tmp/x" }),
    ).toEqual({ driver: "local", storagePath: "/tmp/x" });
  });

  it("fails in production when the driver is unset", () => {
    expect(() => resolveStorageConfig({ NODE_ENV: "production" })).toThrow(
      "CHHAPAI_STORAGE_DRIVER must be set in production",
    );
  });

  it("fails for local disk in production without explicit opt-in", () => {
    expect(() =>
      resolveStorageConfig({
        NODE_ENV: "production",
        CHHAPAI_STORAGE_DRIVER: "local",
      }),
    ).toThrow("ALLOW_LOCAL_STORAGE_IN_PRODUCTION");
    expect(
      resolveStorageConfig({
        NODE_ENV: "production",
        CHHAPAI_STORAGE_DRIVER: "local",
        ALLOW_LOCAL_STORAGE_IN_PRODUCTION: "true",
        STORAGE_PATH: "/data/files",
      }),
    ).toEqual({ driver: "local", storagePath: "/data/files" });
  });

  it("fails on partial Supabase configuration", () => {
    expect(() =>
      resolveStorageConfig({
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "https://project.supabase.co",
      }),
    ).toThrow("SUPABASE_SERVICE_ROLE_KEY");
    expect(() =>
      resolveStorageConfig({
        NODE_ENV: "production",
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      }),
    ).toThrow("SUPABASE_URL");
    // Partial config without an explicit driver also fails instead of
    // silently falling back to local disk.
    expect(() =>
      resolveStorageConfig({ SUPABASE_URL: "https://project.supabase.co" }),
    ).toThrow("incomplete");
  });

  it("resolves Supabase config with the default private bucket", () => {
    expect(
      resolveStorageConfig({
        NODE_ENV: "production",
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "https://project.supabase.co/",
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      }),
    ).toEqual({
      driver: "supabase",
      supabaseUrl: "https://project.supabase.co",
      serviceRoleKey: SERVICE_KEY,
      bucket: "chhapai-documents",
      stagingBucket: "chhapai-staging",
    });
  });

  it("rejects unknown drivers, non-https production URLs and placeholders", () => {
    expect(() => resolveStorageConfig({ CHHAPAI_STORAGE_DRIVER: "s3" })).toThrow(
      "CHHAPAI_STORAGE_DRIVER",
    );
    expect(() =>
      resolveStorageConfig({
        NODE_ENV: "production",
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "http://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      }),
    ).toThrow("https");
    expect(() =>
      resolveStorageConfig({
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "REPLACE_WITH_KEY",
      }),
    ).toThrow("placeholder");
  });
});

describe("SupabaseStorageService (mocked fetch)", () => {
  function makeService(fetchFn: any) {
    return new SupabaseStorageService({
      driver: "supabase",
      supabaseUrl: "https://project.supabase.co",
      serviceRoleKey: SERVICE_KEY,
      bucket: "chhapai-documents",
      stagingBucket: "chhapai-staging",
      fetchFn,
    });
  }

  it("saves with a generated safe key and server-only auth headers", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ Key: "x" }), { status: 200 }),
      );
    const service = makeService(fetchFn);
    const result = await service.save(Buffer.from("%PDF-1.4"), ".pdf");

    expect(result.fileKey).toMatch(/^\d+-[A-Za-z0-9_-]+\.pdf$/);
    expect(result.sizeBytes).toBe(8);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      `https://project.supabase.co/storage/v1/object/chhapai-documents/${result.fileKey}`,
    );
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${SERVICE_KEY}`);
    expect(init.headers.apikey).toBe(SERVICE_KEY);
    expect(init.headers["Content-Type"]).toBe("application/pdf");
    expect(init.headers["x-upsert"]).toBe("false");
    expect(service.getFilePath(result.fileKey)).toBe(result.fileKey);
  });

  it("gets, checks existence and deletes objects", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(Buffer.from("pdf-bytes"), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));
    const service = makeService(fetchFn);

    const buffer = await service.get("123-abc.pdf");
    expect(buffer.toString()).toBe("pdf-bytes");
    expect(fetchFn.mock.calls[0][0]).toContain(
      "/storage/v1/object/authenticated/chhapai-documents/123-abc.pdf",
    );

    expect(await service.exists("123-abc.pdf")).toBe(true);
    expect(fetchFn.mock.calls[1][0]).toContain(
      "/storage/v1/object/info/chhapai-documents/123-abc.pdf",
    );
    expect(await service.exists("missing.pdf")).toBe(false);

    await service.delete("123-abc.pdf");
    expect(fetchFn.mock.calls[3][1].method).toBe("DELETE");
    // Deleting a missing object is a no-op.
    await service.delete("missing.pdf");
  });


  it("creates a signed staging upload without exposing the service key", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          url: "/object/upload/sign/chhapai-staging/shop-1/abc.pdf?token=signed-token",
        }),
        { status: 200 },
      ),
    );
    const service = makeService(fetchFn);
    const result = await service.createStagingUpload("shop-1/abc.pdf");

    expect(result.uploadUrl).toBe(
      "https://project.supabase.co/storage/v1/object/upload/sign/chhapai-staging/shop-1/abc.pdf?token=signed-token",
    );
    expect(result.uploadUrl).not.toContain(SERVICE_KEY);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      "https://project.supabase.co/storage/v1/object/upload/sign/chhapai-staging/shop-1/abc.pdf",
    );
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${SERVICE_KEY}`);
    expect(init.body).toBeUndefined();
    expect(init.headers["x-upsert"]).toBeUndefined();
  });

  it("sends new Supabase secret keys only as apikey", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const service = new SupabaseStorageService({
      driver: "supabase",
      supabaseUrl: "https://project.supabase.co",
      serviceRoleKey: "sb_secret_test-value",
      bucket: "chhapai-documents",
      stagingBucket: "chhapai-staging",
      fetchFn,
    });
    await service.delete("123-abc.pdf");
    const headers = fetchFn.mock.calls[0][1].headers;
    expect(headers.apikey).toBe("sb_secret_test-value");
    expect(headers.Authorization).toBeUndefined();
  });

  it("downloads staging with a hard byte cap and deletes staging objects", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(Buffer.from("123456"), {
          status: 200,
          headers: { "content-length": "6" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from("123456"), {
          status: 200,
          headers: { "content-length": "6" },
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const service = makeService(fetchFn);

    await expect(
      service.downloadStaging("shop-1/abc.pdf", 5),
    ).rejects.toMatchObject({ code: ErrorCode.FILE_TOO_LARGE });
    expect(
      (await service.downloadStaging("shop-1/abc.pdf", 6)).toString(),
    ).toBe("123456");
    await service.deleteStaging("shop-1/abc.pdf");

    expect(fetchFn.mock.calls[0][0]).toContain(
      "/storage/v1/object/authenticated/chhapai-staging/shop-1/abc.pdf",
    );
    expect(fetchFn.mock.calls[2][0]).toContain(
      "/storage/v1/object/chhapai-staging/shop-1/abc.pdf",
    );
    expect(fetchFn.mock.calls[2][1].method).toBe("DELETE");
  });

  it("maps upstream failures to structured errors without leaking the key", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response("upstream detail", { status: 500 }));
    const service = makeService(fetchFn);
    const err: any = await service.get("123-abc.pdf").catch((e) => e);
    expect(err.code).toBe(ErrorCode.STORAGE_ERROR);
    expect(err.getStatus()).toBe(502);
    expect(JSON.stringify(err.getResponse())).not.toContain(SERVICE_KEY);
    expect(err.message).not.toContain(SERVICE_KEY);
  });

  it("maps network failures to 503 without leaking the key", async () => {
    const fetchFn = vi
      .fn()
      .mockRejectedValue(new Error(`connect failed with ${SERVICE_KEY}`));
    const service = makeService(fetchFn);
    const err: any = await service
      .save(Buffer.from("x"), ".pdf")
      .catch((e) => e);
    expect(err.code).toBe(ErrorCode.STORAGE_ERROR);
    expect(err.getStatus()).toBe(503);
    expect(JSON.stringify(err.getResponse())).not.toContain(SERVICE_KEY);
  });

  it("rejects unsafe file keys before any request", async () => {
    const fetchFn = vi.fn();
    const service = makeService(fetchFn);
    await expect(service.get("../secret.pdf")).rejects.toMatchObject({
      code: ErrorCode.STORAGE_ERROR,
    });
    await expect(service.delete("/etc/passwd")).rejects.toMatchObject({
      code: ErrorCode.STORAGE_ERROR,
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("LocalDiskStorageService", () => {
  it("round-trips files and reports missing files as structured errors", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chhapai-storage-"));
    try {
      const service = new LocalDiskStorageService({
        driver: "local",
        storagePath: dir,
      });
      const { fileKey } = await service.save(Buffer.from("hello"), ".pdf");
      expect(await service.exists(fileKey)).toBe(true);
      expect((await service.get(fileKey)).toString()).toBe("hello");
      expect(service.getFilePath(fileKey)).toContain(dir);
      await service.delete(fileKey);
      expect(await service.exists(fileKey)).toBe(false);
      await service.delete(fileKey); // no-op
      await expect(service.get(fileKey)).rejects.toMatchObject({
        code: ErrorCode.STORAGE_ERROR,
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("createStorageService builds the configured driver", () => {
    const local = createStorageService({ STORAGE_PATH: "/tmp/chhapai-x" });
    expect(local).toBeInstanceOf(LocalDiskStorageService);
    const remote = createStorageService(
      {
        CHHAPAI_STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "https://project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      },
      vi.fn() as any,
    );
    expect(remote).toBeInstanceOf(SupabaseStorageService);
  });
});
