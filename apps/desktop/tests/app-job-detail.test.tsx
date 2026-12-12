import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PrintJobDto, Shop } from "../src/renderer/types";
import {
  JobStatus,
  PaymentStatus,
  ColorMode,
  Sides,
  PaperSize,
} from "@chhapai/shared";

const shop: Shop = {
  id: "shop-1",
  slug: "default",
  name: "Chhapai Alpha Print",
  isOpen: true,
  autoPrint: false,
  rateBwSingle: 5,
  rateBwDouble: 4,
  rateColorSingle: 30,
  rateColorDouble: 25,
  maxFileMb: 25,
  maxPages: 200,
  retentionMinutes: 60,
  pendingExpiryHours: 24,
};

const listedJob: PrintJobDto = {
  id: "job-1",
  shopId: "shop-1",
  tokenLabel: "#047",
  tokenSeq: 47,
  publicToken: "tok",
  status: JobStatus.PENDING_APPROVAL,
  customerName: "Fatima Noor",
  uploadId: "upload-1",
  copies: 1,
  colorMode: ColorMode.BW,
  sides: Sides.SINGLE,
  paperSize: PaperSize.A4,
  pagesPerCopy: 2,
  printedPages: 2,
  unitRate: 5,
  calculatedAmount: 10,
  finalAmount: 10,
  paymentStatus: PaymentStatus.UNPAID,
  createdAt: new Date().toISOString(),
  updatedAt: "2026-12-12T10:00:00.000Z",
  // List responses carry no timeline.
  events: undefined,
};

const adminApiMock = vi.hoisted(() => ({
  init: vi.fn(),
  getSettings: vi.fn(),
  getJobs: vi.fn(),
  getJob: vi.fn(),
  getFileBlob: vi.fn(),
  logout: vi.fn(),
}));

vi.mock("../src/renderer/lib/api", () => ({
  adminApi: adminApiMock,
}));

vi.mock("../src/renderer/lib/socket", () => ({
  adminSocket: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onConnectionChange: vi.fn(() => () => {}),
    onAuthFailure: vi.fn(() => () => {}),
    onReconnect: vi.fn(() => () => {}),
    onJobCreated: vi.fn(() => () => {}),
    onJobUpdated: vi.fn(() => () => {}),
    onJobApproved: vi.fn(() => () => {}),
  },
}));

vi.mock("../src/renderer/lib/storage", () => ({
  storage: {
    get: vi.fn(async () => null),
    set: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  },
}));

vi.mock("../src/renderer/lib/printWorker", () => ({
  printWorker: {
    setShop: vi.fn(),
    syncBacklog: vi.fn(),
    handleJobApproved: vi.fn(),
    enqueue: vi.fn(),
  },
}));

vi.mock("../src/renderer/lib/sound", () => ({
  triggerDesktopAlert: vi.fn(),
}));

import { App } from "../src/renderer/App";

describe("App job selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as any).electronAPI;
    adminApiMock.init.mockResolvedValue({
      authenticated: true,
      user: {
        id: "u1",
        shopId: "shop-1",
        email: "owner@example.pk",
        name: "Owner",
        role: "OWNER",
      },
    });
    adminApiMock.getSettings.mockResolvedValue(shop);
    adminApiMock.getJobs.mockResolvedValue({
      data: [listedJob],
      meta: { total: 1 },
    });
    adminApiMock.getJob.mockResolvedValue({
      ...listedJob,
      events: [
        {
          id: "ev-1",
          jobId: "job-1",
          type: "JOB_CREATED",
          fromStatus: null,
          toStatus: "PENDING_APPROVAL",
          message: "Customer ne file upload ki",
          createdAt: "2026-12-12T10:00:00.000Z",
        },
      ],
    });
    adminApiMock.getFileBlob.mockRejectedValue(new Error("no preview"));
  });

  it("fetches job detail with events when a job is selected and shows the timeline", async () => {
    render(<App />);

    // First job is auto-selected; its detail (with events) must be fetched.
    await waitFor(() =>
      expect(adminApiMock.getJob).toHaveBeenCalledWith("job-1"),
    );
    expect((await screen.findAllByText("Fatima Noor")).length).toBeGreaterThan(0);
    // Token label shows a single hash everywhere.
    expect(screen.queryByText("##047")).not.toBeInTheDocument();
    expect(screen.getAllByText("#047").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText(/Timeline/i));

    expect(await screen.findByText("JOB_CREATED")).toBeInTheDocument();
    expect(
      screen.getByText("Customer ne file upload ki"),
    ).toBeInTheDocument();
  });
});
