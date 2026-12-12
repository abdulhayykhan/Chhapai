import { Injectable, HttpStatus, Inject } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { StorageService } from "../storage/storage.service.js";
import { AdminGateway } from "../realtime/admin.gateway.js";
import {
  ApproveJobDto,
  ErrorCode,
  JobStatus,
  PaymentStatus,
  UpdateSettingsDto,
  UserRole,
  validateTransition,
} from "@chhapai/shared";
import { karachiDayRange } from "../common/karachi-time.js";
import { AppException } from "../common/exceptions/app.exception.js";
import { ConfigService } from "@nestjs/config";
import * as QRCode from "qrcode";

export interface ListJobsQuery {
  status?: JobStatus;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject("STORAGE_SERVICE")
    private readonly storage: StorageService,
    private readonly adminGateway: AdminGateway,
    private readonly config: ConfigService,
  ) {}

  private checkTransition(from: JobStatus, to: JobStatus): void {
    try {
      validateTransition(from, to);
    } catch (err: any) {
      throw new AppException(
        ErrorCode.INVALID_STATE_TRANSITION,
        err.message,
        HttpStatus.CONFLICT,
      );
    }
  }

  private requireOwner(
    actorRole: UserRole | string | undefined,
    action: string,
  ) {
    if (actorRole !== UserRole.OWNER) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        `Only the shop owner can ${action}`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /**
   * Atomic conditional state transition. The update only applies when the
   * job is still in the expected status, so two operators acting at the
   * same time cannot both succeed: the loser gets a 409. The job event is
   * written in the same transaction as the state change.
   */
  private async transitionJob(args: {
    shopId: string;
    jobId: string;
    fromStatus: JobStatus;
    toStatus: JobStatus;
    data: Record<string, unknown>;
    eventType: string;
    actorUserId?: string | null;
    message?: string;
    allowedFrom?: JobStatus[];
  }) {
    if (args.allowedFrom && !args.allowedFrom.includes(args.fromStatus)) {
      throw new AppException(
        ErrorCode.INVALID_STATE_TRANSITION,
        `Invalid state transition from ${args.fromStatus} to ${args.toStatus}`,
        HttpStatus.CONFLICT,
      );
    }
    this.checkTransition(args.fromStatus, args.toStatus);

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.printJob.updateMany({
        where: {
          id: args.jobId,
          shopId: args.shopId,
          status: args.fromStatus,
        },
        data: { ...args.data, status: args.toStatus } as any,
      });
      if (result.count === 0) {
        throw new AppException(
          ErrorCode.INVALID_STATE_TRANSITION,
          "Job state changed by another operator. Refresh and retry.",
          HttpStatus.CONFLICT,
        );
      }
      await tx.jobEvent.create({
        data: {
          jobId: args.jobId,
          type: args.eventType,
          fromStatus: args.fromStatus,
          toStatus: args.toStatus,
          actorUserId: args.actorUserId ?? null,
          message: args.message,
        },
      });
      return tx.printJob.findUniqueOrThrow({
        where: { id: args.jobId },
        include: { upload: true },
      });
    });
  }

  async listJobs(shopId: string, query: ListJobsQuery) {
    const page = Math.max(Number(query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(query.pageSize) || 20, 1), 100);
    const skip = (page - 1) * pageSize;

    const where: any = { shopId };

    if (query.status) {
      where.status = query.status;
    }

    if (query.from || query.to) {
      where.createdAt = {};
      if (query.from) {
        where.createdAt.gte = new Date(query.from);
      }
      if (query.to) {
        where.createdAt.lte = new Date(query.to);
      }
    }

    const [data, total] = await Promise.all([
      this.prisma.printJob.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: pageSize,
        include: {
          upload: {
            select: {
              originalName: true,
              sizeBytes: true,
              pageCount: true,
            },
          },
        },
      }),
      this.prisma.printJob.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        pageSize,
        total,
      },
    };
  }

  async getBacklog(shopId: string) {
    return this.prisma.printJob.findMany({
      where: {
        shopId,
        status: JobStatus.APPROVED,
      },
      orderBy: {
        approvedAt: "asc",
      },
      include: {
        upload: {
          select: {
            originalName: true,
            sizeBytes: true,
            pageCount: true,
          },
        },
      },
    });
  }

  async getJobDetail(shopId: string, jobId: string) {
    const job = await this.prisma.printJob.findUnique({
      where: { id: jobId },
      include: {
        events: {
          orderBy: { createdAt: "asc" },
        },
        upload: true,
      },
    });

    if (!job || job.shopId !== shopId) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Job not found",
        HttpStatus.NOT_FOUND,
      );
    }

    return job;
  }

  async getJobFile(shopId: string, jobId: string) {
    const job = await this.getJobDetail(shopId, jobId);
    const buffer = await this.storage.get(job.upload.fileKey);
    return {
      buffer,
      fileName: job.upload.originalName,
    };
  }

  async approveJob(
    shopId: string,
    jobId: string,
    actorUserId: string,
    dto: ApproveJobDto,
    actorRole?: UserRole | string,
  ) {
    const job = await this.getJobDetail(shopId, jobId);

    // Least privilege: staff can approve at the calculated price and mark
    // the job paid, but changing the price is owner-only.
    const isPriceOverride =
      dto.finalAmount !== undefined && dto.finalAmount !== job.calculatedAmount;
    if (isPriceOverride) {
      this.requireOwner(actorRole, "change the price of a job");
    }

    const now = new Date();
    const updateData: Record<string, unknown> = { approvedAt: now };
    if (dto.finalAmount !== undefined) {
      updateData.finalAmount = dto.finalAmount;
    }
    if (dto.markPaid) {
      updateData.paymentStatus = PaymentStatus.PAID;
      updateData.paidAt = now;
    }

    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.APPROVED,
      allowedFrom: [JobStatus.PENDING_APPROVAL],
      data: updateData,
      eventType: "APPROVED",
      actorUserId,
      message: isPriceOverride
        ? `Price adjusted to ${dto.finalAmount} PKR`
        : undefined,
    });

    this.adminGateway.emitJobApproved(shopId, updatedJob);
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async rejectJob(
    shopId: string,
    jobId: string,
    actorUserId: string,
    reason: string,
  ) {
    const job = await this.getJobDetail(shopId, jobId);
    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.REJECTED,
      allowedFrom: [JobStatus.PENDING_APPROVAL],
      data: { rejectReason: reason },
      eventType: "REJECTED",
      actorUserId,
      message: reason,
    });
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async cancelJob(shopId: string, jobId: string, actorUserId: string) {
    const job = await this.getJobDetail(shopId, jobId);
    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.CANCELLED,
      data: {},
      eventType: "CANCELLED",
      actorUserId,
      message: "Cancelled by operator",
    });
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async retryJob(shopId: string, jobId: string, actorUserId: string) {
    const job = await this.getJobDetail(shopId, jobId);
    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.APPROVED,
      allowedFrom: [JobStatus.FAILED],
      data: { failReason: null, approvedAt: new Date() },
      eventType: "RETRIED",
      actorUserId,
      message: "Retried by operator",
    });
    this.adminGateway.emitJobApproved(shopId, updatedJob);
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async markPaid(shopId: string, jobId: string, actorUserId: string) {
    await this.getJobDetail(shopId, jobId);

    const updatedJob = await this.prisma.$transaction(async (tx) => {
      // Atomic and idempotent: only the first mark-paid writes the event.
      const result = await tx.printJob.updateMany({
        where: {
          id: jobId,
          shopId,
          paymentStatus: PaymentStatus.UNPAID,
        },
        data: {
          paymentStatus: PaymentStatus.PAID,
          paidAt: new Date(),
        },
      });
      if (result.count === 1) {
        await tx.jobEvent.create({
          data: {
            jobId,
            type: "PAID",
            actorUserId,
            message: "Marked paid by operator",
          },
        });
      }
      return tx.printJob.findUniqueOrThrow({
        where: { id: jobId },
        include: { upload: true },
      });
    });

    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  /**
   * ATOMIC CLAIM STEP:
   * PRD Section 3.3: "claim must be atomic: update where id matches AND status is APPROVED;
   * if zero rows changed, return 409."
   */
  async claimJob(shopId: string, jobId: string, actorUserId?: string) {
    const claimedJob = await this.prisma.$transaction(async (tx) => {
      const result = await tx.printJob.updateMany({
        where: {
          id: jobId,
          shopId,
          status: JobStatus.APPROVED,
        },
        data: {
          status: JobStatus.PRINTING,
          printStartedAt: new Date(),
        },
      });
      if (result.count === 0) {
        throw new AppException(
          ErrorCode.INVALID_STATE_TRANSITION,
          "Cannot claim job: job is not in APPROVED state or was already claimed",
          HttpStatus.CONFLICT,
        );
      }
      await tx.jobEvent.create({
        data: {
          jobId,
          type: "CLAIMED",
          fromStatus: JobStatus.APPROVED,
          toStatus: JobStatus.PRINTING,
          actorUserId: actorUserId || null,
          message: "Claimed by print worker",
        },
      });
      return tx.printJob.findUniqueOrThrow({
        where: { id: jobId },
        include: { upload: true },
      });
    });

    this.adminGateway.emitJobUpdated(shopId, claimedJob);
    return claimedJob;
  }

  async completeJob(shopId: string, jobId: string, actorUserId?: string) {
    const job = await this.getJobDetail(shopId, jobId);
    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.COMPLETED,
      allowedFrom: [JobStatus.PRINTING],
      data: { completedAt: new Date() },
      eventType: "COMPLETED",
      actorUserId: actorUserId || null,
      message: "Printed successfully",
    });
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async failJob(
    shopId: string,
    jobId: string,
    actorUserId: string | undefined,
    reason: string,
  ) {
    const job = await this.getJobDetail(shopId, jobId);
    const updatedJob = await this.transitionJob({
      shopId,
      jobId,
      fromStatus: job.status as JobStatus,
      toStatus: JobStatus.FAILED,
      allowedFrom: [JobStatus.PRINTING],
      data: { failReason: reason },
      eventType: "FAILED",
      actorUserId: actorUserId || null,
      message: reason,
    });
    this.adminGateway.emitJobUpdated(shopId, updatedJob);
    return updatedJob;
  }

  async getSettings(shopId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
    });

    if (!shop) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Shop not found",
        HttpStatus.NOT_FOUND,
      );
    }

    return shop;
  }

  async updateSettings(
    shopId: string,
    dto: UpdateSettingsDto,
    actorRole?: UserRole | string,
  ) {
    // Settings include pricing, so updates are owner-only. Staff keep
    // queue and print actions, and can still read settings.
    this.requireOwner(actorRole, "update shop settings");
    const updated = await this.prisma.shop.update({
      where: { id: shopId },
      data: dto as any,
    });
    return updated;
  }

  async getDailyReport(shopId: string, dateStr?: string) {
    // Shop-local day boundaries: a job created at 01:00 PKT belongs to
    // that Karachi date, not the previous UTC date.
    let range;
    try {
      range = karachiDayRange(dateStr);
    } catch (err: any) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        err.message,
        HttpStatus.BAD_REQUEST,
      );
    }

    const jobs = await this.prisma.printJob.findMany({
      where: {
        shopId,
        createdAt: {
          gte: range.start,
          lt: range.end,
        },
      },
    });

    const statusCounts: Record<string, number> = {
      [JobStatus.PENDING_APPROVAL]: 0,
      [JobStatus.APPROVED]: 0,
      [JobStatus.PRINTING]: 0,
      [JobStatus.COMPLETED]: 0,
      [JobStatus.REJECTED]: 0,
      [JobStatus.FAILED]: 0,
      [JobStatus.CANCELLED]: 0,
      [JobStatus.EXPIRED]: 0,
    };

    // Rejected, cancelled and expired jobs never produce revenue, even if
    // they were marked paid before reaching that state.
    const nonRevenueStatuses = new Set<string>([
      JobStatus.REJECTED,
      JobStatus.CANCELLED,
      JobStatus.EXPIRED,
    ]);
    // Unpaid revenue only counts work the shop has accepted and can still
    // collect for. Pending jobs are not receivables yet.
    const collectibleStatuses = new Set<string>([
      JobStatus.APPROVED,
      JobStatus.PRINTING,
      JobStatus.COMPLETED,
      JobStatus.FAILED,
    ]);

    let pagesBw = 0;
    let pagesColor = 0;
    let revenuePaid = 0;
    let revenueUnpaid = 0;

    for (const j of jobs) {
      if (j.status in statusCounts) {
        statusCounts[j.status]++;
      }

      if (j.status === JobStatus.COMPLETED) {
        if (j.colorMode === "BW") {
          pagesBw += j.printedPages;
        } else {
          pagesColor += j.printedPages;
        }
      }

      if (nonRevenueStatuses.has(j.status)) {
        continue;
      }
      if (j.paymentStatus === PaymentStatus.PAID) {
        revenuePaid += j.finalAmount;
      } else if (collectibleStatuses.has(j.status)) {
        revenueUnpaid += j.finalAmount;
      }
    }

    return {
      date: range.date,
      totalJobs: jobs.length,
      statusCounts,
      pagesPrinted: {
        bw: pagesBw,
        color: pagesColor,
        total: pagesBw + pagesColor,
      },
      revenue: {
        paid: revenuePaid,
        unpaid: revenueUnpaid,
        total: revenuePaid + revenueUnpaid,
      },
    };
  }

  async generateQr(shopId: string, format: "png" | "svg" = "png") {
    const shop = await this.getSettings(shopId);
    const webUrl = (
      this.config.get<string>("PUBLIC_WEB_URL") ||
      "https://chhapai-web.vercel.app"
    ).replace(/\/+$/, "");
    const targetUrl = `${webUrl}/s/${shop.slug}`;

    if (format === "svg") {
      const svg = await QRCode.toString(targetUrl, { type: "svg", margin: 2 });
      return { contentType: "image/svg+xml", content: Buffer.from(svg) };
    }

    const png = await QRCode.toBuffer(targetUrl, {
      type: "png",
      width: 512,
      margin: 2,
    });
    return { contentType: "image/png", content: png };
  }
}
