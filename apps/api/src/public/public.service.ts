import { Injectable, HttpStatus, Inject } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { StorageService } from "../storage/storage.service.js";
import { ConversionService } from "../conversion/conversion.service.js";
import { TokenService } from "../token/token.service.js";
import { AdminGateway } from "../realtime/admin.gateway.js";
import {
  calcQuote,
  ErrorCode,
  InvalidPageRangeError,
  JobStatus,
  PaperSize,
  QuoteRequestDto,
  CreateJobDto,
  ShopRates,
  CreateUploadSessionDto,
} from "@chhapai/shared";
import { AppException } from "../common/exceptions/app.exception.js";
import { customAlphabet, nanoid } from "nanoid";
import * as path from "path";

// 24-character nanoid per PRD Section 12
const nanoid24 = customAlphabet(
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  24,
);

function shopRates(shop: any): ShopRates {
  return {
    rateBwSingle: Number(shop.rateBwSingle),
    rateBwDouble: Number(shop.rateBwDouble),
    rateColorSingle: Number(shop.rateColorSingle),
    rateColorDouble: Number(shop.rateColorDouble),
    paperSizeMultiplierA3:
      shop.paperSizeMultiplierA3 === null ||
      shop.paperSizeMultiplierA3 === undefined
        ? undefined
        : Number(shop.paperSizeMultiplierA3),
    paperSizeMultiplierLegal:
      shop.paperSizeMultiplierLegal === null ||
      shop.paperSizeMultiplierLegal === undefined
        ? undefined
        : Number(shop.paperSizeMultiplierLegal),
  };
}

function assertUploadNotExpired(upload: { expiresAt?: Date | string | null }) {
  if (!upload.expiresAt) return;
  const expiresAt = new Date(upload.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
    throw new AppException(
      ErrorCode.UPLOAD_EXPIRED,
      "Upload session has expired. Please upload the file again.",
      HttpStatus.GONE,
    );
  }
}

function quoteOrThrow(input: Parameters<typeof calcQuote>[0]) {
  try {
    return calcQuote(input);
  } catch (err) {
    if (err instanceof InvalidPageRangeError) {
      throw new AppException(
        ErrorCode.INVALID_PAGE_RANGE,
        err.message,
        HttpStatus.BAD_REQUEST,
      );
    }
    throw err;
  }
}

const ACCEPTED_UPLOAD_TYPES: Record<string, string[]> = {
  ".pdf": ["application/pdf"],
  ".doc": ["application/msword", "application/octet-stream"],
  ".docx": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/octet-stream",
  ],
  ".xls": ["application/vnd.ms-excel", "application/octet-stream"],
  ".xlsx": [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/octet-stream",
  ],
  ".ppt": ["application/vnd.ms-powerpoint", "application/octet-stream"],
  ".pptx": [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/octet-stream",
  ],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
};

function validateDeclaredUpload(dto: CreateUploadSessionDto) {
  const originalName = path.basename(dto.fileName).slice(0, 255);
  const extension = path.extname(originalName).toLowerCase();
  const allowedMimes = ACCEPTED_UPLOAD_TYPES[extension];
  const declaredMime = dto.contentType.split(";")[0].trim().toLowerCase();
  if (!allowedMimes || !allowedMimes.includes(declaredMime)) {
    throw new AppException(
      ErrorCode.UNSUPPORTED_FILE_TYPE,
      "Unsupported file type. Supported: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, JPG, PNG",
      HttpStatus.BAD_REQUEST,
    );
  }
  return { originalName, extension, declaredMime };
}

@Injectable()
export class PublicService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject("STORAGE_SERVICE")
    private readonly storage: StorageService,
    private readonly conversion: ConversionService,
    private readonly tokenService: TokenService,
    private readonly adminGateway?: AdminGateway,
  ) {}

  async getShopBySlug(slug: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { slug },
      select: {
        id: true,
        slug: true,
        name: true,
        nameUrdu: true,
        isOpen: true,
        rateBwSingle: true,
        rateBwDouble: true,
        rateColorSingle: true,
        rateColorDouble: true,
        paperSizeMultiplierA3: true,
        paperSizeMultiplierLegal: true,
        maxFileMb: true,
        maxPages: true,
      },
    });

    if (!shop) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Shop not found",
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      name: shop.name,
      nameUrdu: shop.nameUrdu,
      isOpen: shop.isOpen,
      rates: shopRates(shop),
      maxFileMb: shop.maxFileMb,
      maxPages: shop.maxPages,
      acceptedTypes: [
        "PDF",
        "DOC",
        "DOCX",
        "XLS",
        "XLSX",
        "PPT",
        "PPTX",
        "JPG",
        "PNG",
      ],
    };
  }

  private async requireOpenShop(slug: string) {
    const shop = await this.prisma.shop.findUnique({ where: { slug } });
    if (!shop) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Shop not found",
        HttpStatus.NOT_FOUND,
      );
    }
    if (!shop.isOpen) {
      throw new AppException(
        ErrorCode.SHOP_CLOSED,
        "Shop is currently closed for uploads",
      );
    }
    return shop;
  }

  private async convertAndStoreUpload(args: {
    shop: any;
    buffer: Buffer;
    originalName: string;
    originalMime: string;
  }) {
    const rules = {
      maxFileMb: args.shop.maxFileMb,
      maxPages: args.shop.maxPages,
    };
    const { pdfBuffer, pageCount } = await this.conversion.processToPdf(
      args.buffer,
      args.originalName,
      args.originalMime,
      rules,
    );
    const { fileKey, sizeBytes } = await this.storage.save(pdfBuffer, ".pdf");
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    try {
      const upload = await this.prisma.upload.create({
        data: {
          shopId: args.shop.id,
          fileKey,
          originalName: args.originalName.slice(0, 255),
          originalMime: args.originalMime,
          sizeBytes,
          pageCount,
          expiresAt,
        },
      });
      return {
        uploadId: upload.id,
        fileName: upload.originalName,
        pageCount: upload.pageCount,
        sizeBytes: upload.sizeBytes,
      };
    } catch (err) {
      await this.storage.delete(fileKey).catch(() => {});
      throw err;
    }
  }

  async handleUpload(slug: string, file: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, "File is required");
    }
    const shop = await this.requireOpenShop(slug);
    return this.convertAndStoreUpload({
      shop,
      buffer: file.buffer,
      originalName: file.originalname,
      originalMime: file.mimetype,
    });
  }

  /**
   * Starts a direct-to-staging upload. The browser receives a signed URL
   * for one generated key and an opaque session id. It never receives the
   * staging key or any storage credential, so it cannot address another
   * shop or session object at finalize time.
   */
  async createUploadSession(slug: string, dto: CreateUploadSessionDto) {
    const shop = await this.requireOpenShop(slug);
    const declared = validateDeclaredUpload(dto);
    const maxBytes = Math.min(shop.maxFileMb, 50) * 1024 * 1024;
    if (dto.sizeBytes > maxBytes) {
      throw new AppException(
        ErrorCode.FILE_TOO_LARGE,
        `File size exceeds limit of ${shop.maxFileMb} MB`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    if (
      !this.storage.supportsDirectUpload ||
      !this.storage.createStagingUpload
    ) {
      return { mode: "multipart" as const };
    }

    const stagingKey = `${shop.id}/${nanoid(32)}${declared.extension}`;
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const session = await this.prisma.pendingUpload.create({
      data: {
        shopId: shop.id,
        stagingKey,
        originalName: declared.originalName,
        declaredMime: declared.declaredMime,
        declaredSize: dto.sizeBytes,
        expiresAt,
      },
    });

    try {
      const signed = await this.storage.createStagingUpload(stagingKey);
      return {
        mode: "direct" as const,
        sessionId: session.id,
        uploadUrl: signed.uploadUrl,
        method: "PUT" as const,
        headers: {
          "Content-Type": declared.declaredMime,
        },
        expiresAt: expiresAt.toISOString(),
      };
    } catch (err) {
      await this.prisma.pendingUpload
        .updateMany({
          where: { id: session.id, status: "PENDING" },
          data: { status: "FAILED" },
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async finalizeUploadSession(slug: string, sessionId: string) {
    const session = await this.prisma.pendingUpload.findUnique({
      where: { id: sessionId },
      include: { shop: true, upload: true },
    });
    if (!session || session.shop.slug !== slug) {
      throw new AppException(
        ErrorCode.UPLOAD_EXPIRED,
        "Upload session not found or expired",
        HttpStatus.NOT_FOUND,
      );
    }

    if (session.status === "COMPLETED" && session.upload) {
      return {
        uploadId: session.upload.id,
        fileName: session.upload.originalName,
        pageCount: session.upload.pageCount,
        sizeBytes: session.upload.sizeBytes,
      };
    }
    if (session.status === "PROCESSING") {
      throw new AppException(
        ErrorCode.INVALID_STATE_TRANSITION,
        "Upload is already being processed",
        HttpStatus.CONFLICT,
      );
    }
    if (session.status !== "PENDING") {
      throw new AppException(
        ErrorCode.UPLOAD_EXPIRED,
        "Upload session is no longer usable. Please upload the file again.",
        HttpStatus.GONE,
      );
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.prisma.pendingUpload.updateMany({
        where: { id: session.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      await this.storage.deleteStaging?.(session.stagingKey).catch(() => {});
      throw new AppException(
        ErrorCode.UPLOAD_EXPIRED,
        "Upload session has expired. Please upload the file again.",
        HttpStatus.GONE,
      );
    }
    if (!session.shop.isOpen) {
      throw new AppException(
        ErrorCode.SHOP_CLOSED,
        "Shop is currently closed for uploads",
      );
    }
    if (!this.storage.downloadStaging || !this.storage.deleteStaging) {
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        "Direct upload is not available on this server",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    // Atomic claim: exactly one finalize request can process a session,
    // even when requests land on different autoscaled API instances.
    const claimed = await this.prisma.pendingUpload.updateMany({
      where: {
        id: session.id,
        shopId: session.shopId,
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      data: { status: "PROCESSING", claimedAt: new Date() },
    });
    if (claimed.count === 0) {
      const latest = await this.prisma.pendingUpload.findUnique({
        where: { id: session.id },
        include: { upload: true },
      });
      if (latest?.status === "COMPLETED" && latest.upload) {
        return {
          uploadId: latest.upload.id,
          fileName: latest.upload.originalName,
          pageCount: latest.upload.pageCount,
          sizeBytes: latest.upload.sizeBytes,
        };
      }
      throw new AppException(
        ErrorCode.INVALID_STATE_TRANSITION,
        "Upload is already being processed",
        HttpStatus.CONFLICT,
      );
    }

    try {
      const maxBytes = Math.min(session.shop.maxFileMb, 50) * 1024 * 1024;
      const buffer = await this.storage.downloadStaging(
        session.stagingKey,
        maxBytes,
      );
      if (buffer.length === 0) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          "Uploaded file is empty",
        );
      }
      // Declared metadata is only a pre-check. Conversion validates the
      // actual signature, Office package structure, size and page count.
      const result = await this.convertAndStoreUpload({
        shop: session.shop,
        buffer,
        originalName: session.originalName,
        originalMime: session.declaredMime,
      });
      await this.prisma.pendingUpload.update({
        where: { id: session.id },
        data: {
          status: "COMPLETED",
          uploadId: result.uploadId,
          completedAt: new Date(),
        },
      });
      return result;
    } catch (err) {
      await this.prisma.pendingUpload
        .updateMany({
          where: { id: session.id, status: "PROCESSING" },
          data: { status: "FAILED" },
        })
        .catch(() => undefined);
      throw err;
    } finally {
      // The original is needed only until conversion finishes. Delete it
      // on success and failure; a failed customer upload must be retried
      // with a fresh session rather than replaying staged bytes.
      await this.storage.deleteStaging(session.stagingKey).catch(() => {});
    }
  }

  async calculateQuote(dto: QuoteRequestDto) {
    const upload = await this.prisma.upload.findUnique({
      where: { id: dto.uploadId },
    });

    if (!upload) {
      throw new AppException(
        ErrorCode.UPLOAD_EXPIRED,
        "Upload not found or expired",
        HttpStatus.NOT_FOUND,
      );
    }
    assertUploadNotExpired(upload);

    const shop = await this.prisma.shop.findUnique({
      where: { id: upload.shopId },
    });

    if (!shop) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Shop not found",
        HttpStatus.NOT_FOUND,
      );
    }

    const quote = quoteOrThrow({
      totalPages: upload.pageCount,
      copies: dto.copies,
      colorMode: dto.colorMode,
      sides: dto.sides,
      pageRange: dto.pageRange,
      paperSize: dto.paperSize ?? PaperSize.A4,
      rates: shopRates(shop),
    });

    return {
      pagesPerCopy: quote.pagesPerCopy,
      printedPages: quote.printedPages,
      unitRate: quote.unitRate,
      paperSize: quote.paperSize,
      paperSizeMultiplier: quote.paperSizeMultiplier,
      total: quote.calculatedAmount,
    };
  }

  async createJob(dto: CreateJobDto) {
    const upload = await this.prisma.upload.findUnique({
      where: { id: dto.uploadId },
      include: { job: true },
    });

    if (!upload) {
      throw new AppException(
        ErrorCode.UPLOAD_EXPIRED,
        "Upload not found or expired",
        HttpStatus.NOT_FOUND,
      );
    }

    assertUploadNotExpired(upload);

    if (upload.job) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        "A job has already been created for this upload",
      );
    }

    const shop = await this.prisma.shop.findUnique({
      where: { id: upload.shopId },
    });

    if (!shop) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Shop not found",
        HttpStatus.NOT_FOUND,
      );
    }

    if (!shop.isOpen) {
      throw new AppException(ErrorCode.SHOP_CLOSED, "Shop is currently closed");
    }

    const quote = quoteOrThrow({
      totalPages: upload.pageCount,
      copies: dto.copies,
      colorMode: dto.colorMode,
      sides: dto.sides,
      pageRange: dto.pageRange,
      paperSize: dto.paperSize ?? PaperSize.A4,
      rates: shopRates(shop),
    });

    const publicToken = nanoid24();

    // Retry token allocation on collision
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts) {
      attempts++;
      try {
        const { tokenDate, tokenSeq, tokenLabel } =
          await this.tokenService.getNextToken(upload.shopId);

        const job = await this.prisma.$transaction(async (tx) => {
          const newJob = await tx.printJob.create({
            data: {
              shopId: upload.shopId,
              tokenDate,
              tokenSeq,
              tokenLabel,
              publicToken,
              status: JobStatus.PENDING_APPROVAL,
              customerName: dto.customerName,
              customerPhone: dto.customerPhone || null,
              uploadId: upload.id,
              copies: dto.copies,
              colorMode: dto.colorMode,
              sides: dto.sides,
              paperSize: dto.paperSize,
              pageRange: dto.pageRange || null,
              pagesPerCopy: quote.pagesPerCopy,
              printedPages: quote.printedPages,
              unitRate: quote.unitRate,
              calculatedAmount: quote.calculatedAmount,
              finalAmount: quote.calculatedAmount,
            },
          });

          await tx.jobEvent.create({
            data: {
              jobId: newJob.id,
              type: "CREATED",
              toStatus: JobStatus.PENDING_APPROVAL,
              message: "Job submitted by customer",
            },
          });

          return newJob;
        });

        // Notify counter staff live
        this.adminGateway?.emitJobCreated(upload.shopId, job);

        return {
          publicToken: job.publicToken,
          tokenLabel: job.tokenLabel,
          status: job.status,
          total: job.finalAmount,
        };
      } catch (err: any) {
        // Prisma unique constraint violation code is P2002
        if (err.code === "P2002" && attempts < maxAttempts) {
          continue;
        }
        throw err;
      }
    }

    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      "Failed to assign unique token sequence, please retry",
    );
  }

  async getJobByPublicToken(publicToken: string) {
    const job = await this.prisma.printJob.findUnique({
      where: { publicToken },
      include: {
        shop: {
          select: { name: true },
        },
      },
    });

    if (!job) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Print job not found",
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      tokenLabel: job.tokenLabel,
      status: job.status,
      total: job.finalAmount,
      paymentStatus: job.paymentStatus,
      rejectReason: job.rejectReason || undefined,
      shopName: job.shop.name,
      createdAt: job.createdAt,
    };
  }

  async cancelJobByPublicToken(publicToken: string) {
    const job = await this.prisma.printJob.findUnique({
      where: { publicToken },
    });

    if (!job) {
      throw new AppException(
        ErrorCode.JOB_NOT_FOUND,
        "Print job not found",
        HttpStatus.NOT_FOUND,
      );
    }

    if (job.status !== JobStatus.PENDING_APPROVAL) {
      throw new AppException(
        ErrorCode.INVALID_STATE_TRANSITION,
        `Cannot cancel job in ${job.status} state. Only pending jobs can be cancelled.`,
        HttpStatus.CONFLICT,
      );
    }

    const updatedJob = await this.prisma.$transaction(async (tx) => {
      // Atomic conditional transition: only cancel if the job is still
      // pending. If staff approved it in the meantime, zero rows change
      // and the customer gets a 409 instead of cancelling an approved job.
      const result = await tx.printJob.updateMany({
        where: { id: job.id, status: JobStatus.PENDING_APPROVAL },
        data: { status: JobStatus.CANCELLED },
      });
      if (result.count === 0) {
        throw new AppException(
          ErrorCode.INVALID_STATE_TRANSITION,
          "Job can no longer be cancelled because its state changed",
          HttpStatus.CONFLICT,
        );
      }

      await tx.jobEvent.create({
        data: {
          jobId: job.id,
          type: "CANCELLED",
          fromStatus: JobStatus.PENDING_APPROVAL,
          toStatus: JobStatus.CANCELLED,
          message: "Cancelled by customer",
        },
      });

      return tx.printJob.findUniqueOrThrow({ where: { id: job.id } });
    });

    return {
      publicToken: updatedJob.publicToken,
      tokenLabel: updatedJob.tokenLabel,
      status: updatedJob.status,
      total: updatedJob.finalAmount,
    };
  }
}
