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
} from "@chhapai/shared";
import { AppException } from "../common/exceptions/app.exception.js";
import { customAlphabet } from "nanoid";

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

  async handleUpload(slug: string, file: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, "File is required");
    }

    const shop = await this.prisma.shop.findUnique({
      where: { slug },
    });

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

    const rules = {
      maxFileMb: shop.maxFileMb,
      maxPages: shop.maxPages,
    };

    // Process and convert to PDF
    const { pdfBuffer, pageCount } = await this.conversion.processToPdf(
      file.buffer,
      file.originalname,
      file.mimetype,
      rules,
    );

    // Save to disk storage
    const { fileKey, sizeBytes } = await this.storage.save(pdfBuffer, ".pdf");

    // Create Upload record
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000); // 2 hours upload session
    let upload;
    try {
      upload = await this.prisma.upload.create({
        data: {
          shopId: shop.id,
          fileKey,
          originalName: file.originalname.slice(0, 255),
          originalMime: file.mimetype,
          sizeBytes,
          pageCount,
          expiresAt,
        },
      });
    } catch (err) {
      // Do not leave an orphaned customer file in storage.
      await this.storage.delete(fileKey).catch(() => {});
      throw err;
    }

    return {
      uploadId: upload.id,
      fileName: upload.originalName,
      pageCount: upload.pageCount,
      sizeBytes: upload.sizeBytes,
    };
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
