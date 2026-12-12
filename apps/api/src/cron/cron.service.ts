import { Injectable, Logger, Inject } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service.js";
import { StorageService } from "../storage/storage.service.js";
import { AdminGateway } from "../realtime/admin.gateway.js";
import { JobStatus } from "@chhapai/shared";

// Terminal states whose files may be deleted after retention. FAILED is
// deliberately absent: a failed job can still be retried, so its file must
// be kept until it completes, is cancelled, or otherwise reaches a
// terminal state.
export const FILE_CLEANUP_STATUSES = [
  JobStatus.COMPLETED,
  JobStatus.REJECTED,
  JobStatus.CANCELLED,
  JobStatus.EXPIRED,
] as const;

@Injectable()
export class CronService {
  private readonly logger = new Logger(CronService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject("STORAGE_SERVICE")
    private readonly storage: StorageService,
    private readonly adminGateway: AdminGateway,
  ) {}

  @Cron("*/10 * * * *") // Run every 10 minutes per PRD B6
  async runMaintenanceCron() {
    this.logger.log("Starting 10-minute maintenance cron...");
    const results = await Promise.allSettled([
      this.expireOldPendingJobs(),
      this.deleteOrphanUploads(),
      this.handleStalePrintingJobs(),
      this.cleanupExpiredFiles(),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        this.logger.error("Maintenance cron task failed");
      }
    }
    this.logger.log("Maintenance cron completed.");
  }

  /**
   * Atomically transitions one job if it is still in the expected state
   * (and still matches the extra condition), writing the job event in the
   * same transaction. Returns false when another actor won the race.
   */
  private async transitionIfStill(args: {
    jobId: string;
    fromStatus: JobStatus;
    toStatus: JobStatus;
    data: Record<string, unknown>;
    eventType: string;
    message: string;
    extraWhere?: Record<string, unknown>;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.printJob.updateMany({
        where: {
          id: args.jobId,
          status: args.fromStatus,
          ...(args.extraWhere ?? {}),
        } as any,
        data: { ...args.data, status: args.toStatus } as any,
      });
      if (result.count === 0) {
        return false;
      }
      await tx.jobEvent.create({
        data: {
          jobId: args.jobId,
          type: args.eventType,
          fromStatus: args.fromStatus,
          toStatus: args.toStatus,
          message: args.message,
        },
      });
      return true;
    });
  }

  /**
   * 1. Expire pending jobs older than pendingExpiryHours
   */
  async expireOldPendingJobs() {
    const shops = await this.prisma.shop.findMany({
      select: { id: true, pendingExpiryHours: true },
    });

    for (const shop of shops) {
      const cutoff = new Date(
        Date.now() - shop.pendingExpiryHours * 60 * 60 * 1000,
      );

      const expiredJobs = await this.prisma.printJob.findMany({
        where: {
          shopId: shop.id,
          status: JobStatus.PENDING_APPROVAL,
          createdAt: { lt: cutoff },
        },
      });

      for (const job of expiredJobs) {
        const transitioned = await this.transitionIfStill({
          jobId: job.id,
          fromStatus: JobStatus.PENDING_APPROVAL,
          toStatus: JobStatus.EXPIRED,
          data: {},
          eventType: "EXPIRED",
          message: `Expired after ${shop.pendingExpiryHours} hours without approval`,
          extraWhere: { createdAt: { lt: cutoff } },
        });
        if (transitioned) {
          this.adminGateway.emitJobUpdated(shop.id, {
            ...job,
            status: JobStatus.EXPIRED,
          });
        }
      }
    }
  }

  /**
   * 2. Delete orphan uploads older than 1 hour. The row is claimed with a
   * conditional delete first, so an upload that just became a job never
   * loses its file; the stored object is deleted afterwards.
   */
  async deleteOrphanUploads() {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

    const orphanUploads = await this.prisma.upload.findMany({
      where: {
        job: null,
        createdAt: { lt: oneHourAgo },
      },
    });

    for (const upload of orphanUploads) {
      const claimed = await this.prisma.upload.deleteMany({
        where: {
          id: upload.id,
          job: null,
          createdAt: { lt: oneHourAgo },
        },
      });
      if (claimed.count === 0) {
        continue;
      }
      try {
        await this.storage.delete(upload.fileKey);
      } catch {
        this.logger.warn("Failed to delete orphan upload file from storage");
      }
    }
  }

  /**
   * 3. Mark PRINTING older than 5 min as FAILED (reason: print worker timeout)
   */
  async handleStalePrintingJobs() {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    const staleJobs = await this.prisma.printJob.findMany({
      where: {
        status: JobStatus.PRINTING,
        printStartedAt: { lt: fiveMinutesAgo },
      },
    });

    for (const job of staleJobs) {
      const transitioned = await this.transitionIfStill({
        jobId: job.id,
        fromStatus: JobStatus.PRINTING,
        toStatus: JobStatus.FAILED,
        data: { failReason: "print worker timeout" },
        eventType: "FAILED",
        message: "print worker timeout",
        extraWhere: { printStartedAt: { lt: fiveMinutesAgo } },
      });
      if (transitioned) {
        this.adminGateway.emitJobUpdated(job.shopId, {
          ...job,
          status: JobStatus.FAILED,
          failReason: "print worker timeout",
        });
      }
    }
  }

  /**
   * 4. Delete files of finished jobs past retention and set fileDeletedAt.
   * FAILED jobs are excluded because they can still be retried. The
   * fileDeletedAt flag is set with a conditional update so concurrent
   * cron runs cannot double-process a job.
   */
  async cleanupExpiredFiles() {
    const shops = await this.prisma.shop.findMany({
      select: { id: true, retentionMinutes: true },
    });

    for (const shop of shops) {
      const cutoff = new Date(Date.now() - shop.retentionMinutes * 60 * 1000);

      const jobsToCleanup = await this.prisma.printJob.findMany({
        where: {
          shopId: shop.id,
          status: { in: [...FILE_CLEANUP_STATUSES] },
          fileDeletedAt: null,
          updatedAt: { lt: cutoff },
        },
        include: {
          upload: true,
        },
      });

      for (const job of jobsToCleanup) {
        if (job.upload?.fileKey) {
          try {
            await this.storage.delete(job.upload.fileKey);
          } catch {
            // Leave fileDeletedAt unset so a later run retries deletion.
            this.logger.warn("Failed to delete expired job file");
            continue;
          }
        }

        await this.prisma.printJob.updateMany({
          where: {
            id: job.id,
            status: { in: [...FILE_CLEANUP_STATUSES] },
            fileDeletedAt: null,
          },
          data: { fileDeletedAt: new Date() },
        });
      }
    }
  }
}
