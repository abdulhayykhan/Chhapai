import { describe, expect, it, vi } from "vitest";
import {
  JobPoller,
  findNewPendingJobs,
  mergePolledJobs,
} from "../src/renderer/lib/jobPolling";
import { PrintJobDto } from "../src/renderer/types";
import { JobStatus } from "@chhapai/shared";

function job(overrides: Partial<PrintJobDto>): PrintJobDto {
  return {
    id: "job-1",
    shopId: "shop-1",
    tokenLabel: "#001",
    tokenSeq: 1,
    publicToken: "token",
    status: JobStatus.PENDING_APPROVAL,
    customerName: "Customer",
    uploadId: "upload-1",
    copies: 1,
    colorMode: "BW",
    sides: "SINGLE",
    paperSize: "A4",
    pagesPerCopy: 1,
    printedPages: 1,
    unitRate: 5,
    calculatedAmount: 5,
    finalAmount: 5,
    paymentStatus: "UNPAID",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    ...overrides,
  } as PrintJobDto;
}

describe("desktop job polling fallback", () => {
  it("merges fresh rows, dedupes, preserves events, and drops stale rows", () => {
    const current = [
      job({
        id: "job-1",
        events: [
          {
            id: "event-1",
            jobId: "job-1",
            type: "CREATED",
            createdAt: "2026-12-13T10:00:00.000Z",
          },
        ],
      }),
      job({ id: "stale", createdAt: "2026-12-13T09:00:00.000Z" }),
    ];
    const incoming = [
      job({ id: "job-1", status: JobStatus.APPROVED }),
      job({ id: "job-1", status: JobStatus.APPROVED }),
      job({
        id: "job-2",
        tokenLabel: "#002",
        createdAt: "2026-12-13T11:00:00.000Z",
      }),
    ];

    const merged = mergePolledJobs(current, incoming);

    expect(merged.map((item) => item.id)).toEqual(["job-2", "job-1"]);
    expect(merged[1].status).toBe("APPROVED");
    expect(merged[1].events).toHaveLength(1);
    expect(findNewPendingJobs(current, merged).map((item) => item.id)).toEqual([
      "job-2",
    ]);
  });

  it("does not overlap polls and backs off after errors", async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch: ((jobs: PrintJobDto[]) => void) | undefined;
      const fetchJobs = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<PrintJobDto[]>((resolve) => {
              resolveFetch = resolve;
            }),
        )
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue([]);
      const onJobs = vi.fn();
      const onError = vi.fn();
      const poller = new JobPoller({
        fetchJobs,
        onJobs,
        onError,
        intervalMs: 1000,
      });

      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      poller.refreshNow();
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchJobs).toHaveBeenCalledTimes(1);

      resolveFetch?.([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchJobs).toHaveBeenCalledTimes(2);
      expect(onError).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1999);
      expect(fetchJobs).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchJobs).toHaveBeenCalledTimes(3);
      poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
