import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  CronService,
  isInternalCronEnabled,
} from "../src/cron/cron.service.js";
import { isValidCronAuthorization } from "../src/cron/cron.controller.js";
import { JobStatus } from "@chhapai/shared";

describe("CronService Maintenance (PRD Section 5 B6)", () => {
  let cronService: CronService;
  let mockPrisma: any;
  let mockStorage: any;
  let mockGateway: any;

  beforeEach(() => {
    mockStorage = {
      delete: vi.fn().mockResolvedValue(undefined),
      deleteStaging: vi.fn().mockResolvedValue(undefined),
    };
    mockGateway = {
      emitJobUpdated: vi.fn(),
    };
    mockPrisma = {
      shop: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: "shop-1", pendingExpiryHours: 24, retentionMinutes: 60 },
          ]),
      },
      printJob: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      upload: {
        findMany: vi.fn().mockResolvedValue([]),
        delete: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      jobEvent: {
        create: vi.fn().mockResolvedValue({}),
      },
      pendingUpload: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: async (fn: any) => fn(mockPrisma),
    };

    cronService = new CronService(mockPrisma, mockStorage, mockGateway);
  });

  it("marks stale PRINTING jobs older than 5 min as FAILED with print worker timeout", async () => {
    const staleJob = {
      id: "stale-job-1",
      shopId: "shop-1",
      status: JobStatus.PRINTING,
      printStartedAt: new Date(Date.now() - 6 * 60 * 1000), // 6 minutes ago
    };

    mockPrisma.printJob.findMany.mockResolvedValue([staleJob]);

    await cronService.handleStalePrintingJobs();

    expect(mockPrisma.printJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "stale-job-1",
          status: JobStatus.PRINTING,
        }),
        data: expect.objectContaining({
          status: JobStatus.FAILED,
          failReason: "print worker timeout",
        }),
      }),
    );
    expect(mockGateway.emitJobUpdated).toHaveBeenCalled();
  });

  it("deletes orphan uploads older than 1 hour", async () => {
    const orphanUpload = {
      id: "upload-orphan-1",
      fileKey: "orphan.pdf",
      createdAt: new Date(Date.now() - 70 * 60 * 1000), // 70 minutes ago
    };

    mockPrisma.upload.findMany.mockResolvedValue([orphanUpload]);

    await cronService.deleteOrphanUploads();

    expect(mockStorage.delete).toHaveBeenCalledWith("orphan.pdf");
    expect(mockPrisma.upload.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "upload-orphan-1", job: null }),
    });
  });

  it("deletes files of finished jobs past retention and sets fileDeletedAt", async () => {
    const finishedJob = {
      id: "completed-job-1",
      shopId: "shop-1",
      status: JobStatus.COMPLETED,
      fileDeletedAt: null,
      updatedAt: new Date(Date.now() - 70 * 60 * 1000), // past 60 min retention
      upload: {
        fileKey: "done.pdf",
      },
    };

    mockPrisma.printJob.findMany.mockResolvedValue([finishedJob]);

    await cronService.cleanupExpiredFiles();

    expect(mockStorage.delete).toHaveBeenCalledWith("done.pdf");
    expect(mockPrisma.printJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "completed-job-1",
          fileDeletedAt: null,
        }),
        data: expect.objectContaining({
          fileDeletedAt: expect.any(Date),
        }),
      }),
    );
  });

  it("does not delete FAILED job files while retry is possible", async () => {
    await cronService.cleanupExpiredFiles();
    const where = mockPrisma.printJob.findMany.mock.calls.at(-1)[0].where;
    expect(where.status.in).not.toContain(JobStatus.FAILED);
    expect(where.status.in).toEqual(
      expect.arrayContaining([
        JobStatus.COMPLETED,
        JobStatus.REJECTED,
        JobStatus.CANCELLED,
        JobStatus.EXPIRED,
      ]),
    );
  });

  it("expire uses a conditional transition and skips lost races", async () => {
    const job = {
      id: "pending-old",
      shopId: "shop-1",
      status: JobStatus.PENDING_APPROVAL,
      createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
    };
    mockPrisma.printJob.findMany.mockResolvedValue([job]);
    mockPrisma.printJob.updateMany.mockResolvedValue({ count: 0 });

    await cronService.expireOldPendingJobs();

    expect(mockPrisma.printJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "pending-old",
          status: JobStatus.PENDING_APPROVAL,
        }),
        data: expect.objectContaining({ status: JobStatus.EXPIRED }),
      }),
    );
    expect(mockPrisma.jobEvent.create).not.toHaveBeenCalled();
    expect(mockGateway.emitJobUpdated).not.toHaveBeenCalled();
  });

  it("orphan cleanup does not delete the file when the row was claimed by a job", async () => {
    mockPrisma.upload.findMany.mockResolvedValue([
      {
        id: "upload-raced",
        fileKey: "raced.pdf",
        createdAt: new Date(Date.now() - 70 * 60 * 1000),
      },
    ]);
    mockPrisma.upload.deleteMany.mockResolvedValue({ count: 0 });

    await cronService.deleteOrphanUploads();

    expect(mockStorage.delete).not.toHaveBeenCalled();
  });

  it("expires abandoned staging sessions and deletes staged originals", async () => {
    mockPrisma.pendingUpload.findMany.mockResolvedValue([
      {
        id: "pending-1",
        stagingKey: "shop-1/staged.pdf",
        status: "PENDING",
      },
    ]);

    await cronService.cleanupPendingUploads();

    expect(mockPrisma.pendingUpload.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "pending-1", status: "PENDING" }),
      data: { status: "EXPIRED" },
    });
    expect(mockStorage.deleteStaging).toHaveBeenCalledWith(
      "shop-1/staged.pdf",
    );
  });

  it("validates cron bearer secrets and fails closed when unset or short", () => {
    const secret = "a".repeat(40);
    expect(isValidCronAuthorization(`Bearer ${secret}`, secret)).toBe(true);
    expect(isValidCronAuthorization("Bearer wrong", secret)).toBe(false);
    expect(isValidCronAuthorization(undefined, secret)).toBe(false);
    expect(isValidCronAuthorization(`Bearer ${secret}`, undefined)).toBe(false);
    expect(isValidCronAuthorization("Bearer short", "short")).toBe(false);
  });

  it("disables the internal timer on Vercel unless explicitly enabled", () => {
    expect(isInternalCronEnabled({})).toBe(true);
    expect(isInternalCronEnabled({ VERCEL: "1" })).toBe(false);
    expect(
      isInternalCronEnabled({ VERCEL: "1", INTERNAL_CRON_ENABLED: "true" }),
    ).toBe(true);
    expect(isInternalCronEnabled({ INTERNAL_CRON_ENABLED: "false" })).toBe(
      false,
    );
  });

});
