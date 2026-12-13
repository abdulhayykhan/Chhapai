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
  private maintenanceRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject("STORAGE_SERVICE")
    private readonly storage: StorageService,
    private readonly adminGateway: AdminGateway,
  ) {}

  @Cron("*/10 * * * *") // Run every 10 minutes per PRD B6
  async runMaintenanceCron() {
    if (!isInternalCronEnabled(process.env)) {
      return { skipped: true, reason: "internal-cron-disabled" };
    }
    return this.runMaintenanceNow();
  }

  /**
   * Runs maintenance once. A process-local guard stops overlapping calls
   * on one instance. A transaction-scoped Postgres advisory lock stops
   * overlapping calls across autoscaled instances when the database
   * supports it; the individual transitions are also atomic.
   */
  async runMaintenanceNow(): Promise<{
    skipped: boolean;
    reason?: string;
    failures?: number;
  }> {
    if (this.maintenanceRunning) {
      return { skipped: true, reason: "already-running" };
    }
    this.maintenanceRunning = true;
    try {
      const runTasks = async () => {
        this.logger.log("Starting maintenance run...");
        // Run sequentially: the advisory-lock transaction holds one pooled
        // connection while tasks use the Prisma pool. Parallel tasks would
        // needlessly exhaust a small serverless connection pool.
        const tasks = [
          () => this.expireOldPendingJobs(),
          () => this.deleteOrphanUploads(),
          () => this.cleanupPendingUploads(),
          () => this.handleStalePrintingJobs(),
          () => this.cleanupExpiredFiles(),
        ];
        let failures = 0;
        for (const task of tasks) {
          try {
            await task();
          } catch {
            failures += 1;
          }
        }
        if (failures > 0) {
          this.logger.error(
            `Maintenance run completed with ${failures} failed task(s)`,
          );
        } else {
          this.logger.log("Maintenance run completed.");
        }
        return { skipped: false, failures };
      };

      const prismaAny = this.prisma as any;
      if (typeof prismaAny.$transaction === "function") {
        let lockAcquired = true;
        const result = await prismaAny.$transaction(
          async (tx: any) => {
            if (typeof tx.$queryRawUnsafe === "function") {
              const rows = await tx.$queryRawUnsafe(
                "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked",
                "chhapai-maintenance",
              );
              lockAcquired = Boolean(rows?.[0]?.locked);
              if (!lockAcquired) {
                return { skipped: true, reason: "already-running" };
              }
            }
            return runTasks();
          },
          { timeout: 120_000 },
        );
        return result;
      }
      return runTasks();
    } finally {
      this.maintenanceRunning = false;
    }
  }

  /**
   * Expires abandoned direct-upload sessions and removes staged originals.
   * PROCESSING rows older than the session expiry are also reclaimed: a
   * finalize request cannot legitimately outlive its 30 minute session.
   */
  async cleanupPendingUploads() {
    const pendingUpload = (this.prisma as any).pendingUpload;
    if (!pendingUpload?.findMany) return;
    const now = new Date();
    const stale = await pendingUpload.findMany({
      where: {
        status: { in: ["PENDING", "PROCESSING", "FAILED"] },
        expiresAt: { lt: now },
      },
      select: { id: true, stagingKey: true, status: true },
      take: 200,
    });
    for (const session of stale) {
      const claimed = await pendingUpload.updateMany({
        where: {
          id: session.id,
          status: session.status,
          expiresAt: { lt: now },
        },
        data: { status: "EXPIRED" },
      });
      if (claimed.count === 0) continue;
      await this.storage.deleteStaging?.(session.stagingKey).catch(() => {
        this.logger.warn("Failed to delete expired staging object");
      });
    }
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


/**
 * Internal timers are right for an always-on host. On Vercel the container
 * scales to zero, so scheduled HTTP invocation is the reliable trigger and
 * the internal timer defaults off there. INTERNAL_CRON_ENABLED can force
 * either behavior explicitly.
 */
export function isInternalCronEnabled(
  env: Record<string, string | undefined>,
): boolean {
  const explicit = env.INTERNAL_CRON_ENABLED?.trim().toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return env.VERCEL?.trim() !== "1";
}
