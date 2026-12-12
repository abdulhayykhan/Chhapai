import { HttpStatus, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { spawn } from "child_process";
import { ErrorCode } from "@chhapai/shared";
import { AppException } from "../common/exceptions/app.exception.js";

export interface ProcessedDocument {
  pdfBuffer: Buffer;
  pageCount: number;
}

export interface ValidationRules {
  maxFileMb: number;
  maxPages: number;
}

export interface ConversionConfig {
  libreOfficePath?: string;
  /** Maximum conversions waiting behind the one running. */
  maxQueueSize: number;
  /** Hard timeout for every conversion subprocess. */
  timeoutMs: number;
  /** WSL LibreOffice fallback, Windows only, opt-in. */
  allowWsl: boolean;
  /** Maximum decoded image pixels (decompression bomb guard). */
  maxImagePixels: number;
}

const OOXML_EXTENSIONS = [".docx", ".xlsx", ".pptx"];
const LEGACY_OFFICE_EXTENSIONS = [".doc", ".xls", ".ppt"];

// OOXML (zip) sanity limits. A legitimate office file within the upload
// size cap stays far below these; zip bombs do not.
export const MAX_OOXML_ENTRIES = 5000;
export const MAX_OOXML_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_OOXML_ENTRY_BYTES = 128 * 1024 * 1024;
export const MAX_OOXML_COMPRESSION_RATIO = 100;

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export function resolveConversionConfig(
  env: Record<string, string | undefined>,
): ConversionConfig {
  return {
    libreOfficePath: env.LIBREOFFICE_PATH?.trim() || undefined,
    maxQueueSize: parsePositiveInt(
      env.CONVERSION_MAX_QUEUE,
      5,
      "CONVERSION_MAX_QUEUE",
    ),
    timeoutMs: parsePositiveInt(
      env.CONVERSION_TIMEOUT_MS,
      60_000,
      "CONVERSION_TIMEOUT_MS",
    ),
    allowWsl: env.CONVERSION_ALLOW_WSL?.trim().toLowerCase() === "true",
    maxImagePixels: parsePositiveInt(
      env.IMAGE_MAX_PIXELS,
      50_000_000,
      "IMAGE_MAX_PIXELS",
    ),
  };
}

export interface OoxmlZipInfo {
  entryCount: number;
  totalUncompressedBytes: number;
  entryNames: string[];
}

/**
 * Inspects the zip central directory of an OOXML file without decompressing
 * anything. Rejects archives with too many entries, excessive uncompressed
 * size, or a compression ratio typical of a zip bomb, and verifies the
 * package contains the parts expected for its extension.
 */
export function inspectOoxmlZip(
  buffer: Buffer,
  extension: string,
): OoxmlZipInfo {
  const fail = (message: string): never => {
    throw new AppException(ErrorCode.UNSUPPORTED_FILE_TYPE, message);
  };

  // End of central directory record is in the last 64 KiB + 22 bytes.
  const searchStart = Math.max(0, buffer.length - (65536 + 22));
  let eocd = -1;
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    fail("Office document is not a valid OOXML package");
  }

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralDirectorySize = buffer.readUInt32LE(eocd + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(eocd + 16);

  if (entryCount === 0xffff || centralDirectoryOffset === 0xffffffff) {
    fail("Office document package is too large");
  }
  if (entryCount < 1 || entryCount > MAX_OOXML_ENTRIES) {
    fail("Office document package has too many entries");
  }
  if (
    centralDirectoryOffset + centralDirectorySize > buffer.length ||
    centralDirectorySize < entryCount * 46
  ) {
    fail("Office document package directory is corrupt");
  }

  const entryNames: string[] = [];
  let totalUncompressedBytes = 0;
  let offset = centralDirectoryOffset;
  for (let index = 0; index < entryCount; index++) {
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x02014b50
    ) {
      fail("Office document package directory is corrupt");
    }
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) {
      fail("Office document package directory is corrupt");
    }
    if (uncompressedSize === 0xffffffff) {
      fail("Office document package is too large");
    }
    if (uncompressedSize > MAX_OOXML_ENTRY_BYTES) {
      fail("Office document contains an oversized part");
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_OOXML_UNCOMPRESSED_BYTES) {
      fail("Office document expands to an unreasonable size");
    }
    entryNames.push(buffer.subarray(nameStart, nameEnd).toString("utf8"));
    offset = nameEnd + extraLength + commentLength;
  }

  if (
    buffer.length > 0 &&
    totalUncompressedBytes / buffer.length > MAX_OOXML_COMPRESSION_RATIO
  ) {
    fail("Office document has an unreasonable compression ratio");
  }

  const requiredParts: Record<string, string> = {
    ".docx": "word/document.xml",
    ".xlsx": "xl/workbook.xml",
    ".pptx": "ppt/presentation.xml",
  };
  const required = requiredParts[extension];
  if (
    !entryNames.includes("[Content_Types].xml") ||
    (required && !entryNames.includes(required))
  ) {
    fail("Office document package is missing required parts");
  }

  return { entryCount, totalUncompressedBytes, entryNames };
}

// A4 dimensions in points: 210mm x 297mm at 72 dpi.
export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;
export const PAGE_MARGIN_PT = 20;

/**
 * Fits an image inside the A4 margins using its physical size at the
 * stated DPI. Tiny images are not blown up to fill the page: drawing is
 * capped at twice the natural size and at an effective 72 DPI, whichever
 * is smaller. Large images scale down to the margins.
 */
export function fitImageToA4(
  widthPx: number,
  heightPx: number,
  densityDpi?: number,
): { drawWidth: number; drawHeight: number } {
  const maxWidth = A4_WIDTH_PT - PAGE_MARGIN_PT * 2;
  const maxHeight = A4_HEIGHT_PT - PAGE_MARGIN_PT * 2;
  const dpi =
    densityDpi && Number.isFinite(densityDpi) && densityDpi >= 10
      ? Math.min(densityDpi, 1200)
      : 96;
  const naturalWidth = (widthPx * 72) / dpi;
  const naturalHeight = (heightPx * 72) / dpi;

  const fitScale = Math.min(maxWidth / naturalWidth, maxHeight / naturalHeight);
  // Upscale cap: at most 2x natural size, and never below 72 effective DPI
  // (drawn width in points never exceeds the pixel width).
  const upscaleCap = Math.min(
    2,
    widthPx / naturalWidth,
    heightPx / naturalHeight,
  );
  const scale = Math.min(fitScale, upscaleCap);

  return {
    drawWidth: naturalWidth * scale,
    drawHeight: naturalHeight * scale,
  };
}

interface SubprocessResult {
  code: number | null;
  stderr: string;
  timedOut: boolean;
  spawnError?: Error;
}

@Injectable()
export class ConversionService {
  private readonly logger = new Logger(ConversionService.name);
  private readonly config: ConversionConfig;
  private running = false;
  private readonly waiters: Array<() => void> = [];

  constructor(@Optional() configService?: ConfigService) {
    const env: Record<string, string | undefined> = {};
    const keys = [
      "LIBREOFFICE_PATH",
      "CONVERSION_MAX_QUEUE",
      "CONVERSION_TIMEOUT_MS",
      "CONVERSION_ALLOW_WSL",
      "IMAGE_MAX_PIXELS",
    ];
    for (const key of keys) {
      env[key] = configService?.get<string>(key) ?? process.env[key];
    }
    this.config = resolveConversionConfig(env);
  }

  /**
   * Bounded serial queue. One conversion runs at a time; when the waiting
   * queue is full, callers get a clear 503 instead of unbounded latency
   * and memory growth.
   */
  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.running) {
      if (this.waiters.length >= this.config.maxQueueSize) {
        throw new AppException(
          ErrorCode.CONVERSION_BUSY,
          "Document conversion is busy right now. Please retry shortly.",
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.running = true;
    try {
      return await task();
    } finally {
      const next = this.waiters.shift();
      if (next) {
        next();
      } else {
        this.running = false;
      }
    }
  }

  /**
   * Validate file buffer and magic bytes.
   */
  validateFile(
    fileBuffer: Buffer,
    originalName: string,
    mimeType: string,
    rules: ValidationRules,
  ): { detectedType: "pdf" | "image" | "office"; extension: string } {
    const sizeMb = fileBuffer.length / (1024 * 1024);
    if (sizeMb > rules.maxFileMb) {
      throw new AppException(
        ErrorCode.FILE_TOO_LARGE,
        `File size (${sizeMb.toFixed(1)} MB) exceeds limit of ${rules.maxFileMb} MB`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    const ext = path.extname(originalName).toLowerCase();

    // 1. Check PDF
    if (ext === ".pdf") {
      const isPdf = fileBuffer.subarray(0, 5).toString("ascii") === "%PDF-";
      if (!isPdf) {
        throw new AppException(
          ErrorCode.UNSUPPORTED_FILE_TYPE,
          "Invalid PDF file signature",
        );
      }
      return { detectedType: "pdf", extension: ".pdf" };
    }

    // 2. Check Images
    if ([".jpg", ".jpeg", ".png"].includes(ext)) {
      const isJpg =
        fileBuffer[0] === 0xff &&
        fileBuffer[1] === 0xd8 &&
        fileBuffer[2] === 0xff;
      const isPng =
        fileBuffer[0] === 0x89 &&
        fileBuffer[1] === 0x50 &&
        fileBuffer[2] === 0x4e &&
        fileBuffer[3] === 0x47;

      if (!isJpg && !isPng) {
        throw new AppException(
          ErrorCode.UNSUPPORTED_FILE_TYPE,
          "Invalid image signature",
        );
      }
      return { detectedType: "image", extension: ext };
    }

    // 3. Check Office Files. OOXML formats must be zip packages and legacy
    // formats must be OLE compound files; a mismatched signature is
    // rejected instead of being handed to LibreOffice.
    if (
      OOXML_EXTENSIONS.includes(ext) ||
      LEGACY_OFFICE_EXTENSIONS.includes(ext)
    ) {
      const isZip =
        fileBuffer[0] === 0x50 &&
        fileBuffer[1] === 0x4b &&
        (fileBuffer[2] === 0x03 ||
          fileBuffer[2] === 0x05 ||
          fileBuffer[2] === 0x07);
      const isCfb =
        fileBuffer[0] === 0xd0 &&
        fileBuffer[1] === 0xcf &&
        fileBuffer[2] === 0x11 &&
        fileBuffer[3] === 0xe0;

      if (OOXML_EXTENSIONS.includes(ext)) {
        if (!isZip) {
          throw new AppException(
            ErrorCode.UNSUPPORTED_FILE_TYPE,
            "Invalid Office document signature",
          );
        }
        inspectOoxmlZip(fileBuffer, ext);
      } else if (!isCfb) {
        throw new AppException(
          ErrorCode.UNSUPPORTED_FILE_TYPE,
          "Invalid Office document signature",
        );
      }
      return { detectedType: "office", extension: ext };
    }

    throw new AppException(
      ErrorCode.UNSUPPORTED_FILE_TYPE,
      `Unsupported file extension: ${ext}. Supported: PDF, DOCX, XLSX, PPTX, JPG, PNG`,
    );
  }

  /**
   * Processes uploaded file and converts to validated PDF with page count.
   */
  async processToPdf(
    fileBuffer: Buffer,
    originalName: string,
    mimeType: string,
    rules: ValidationRules,
  ): Promise<ProcessedDocument> {
    const { detectedType, extension } = this.validateFile(
      fileBuffer,
      originalName,
      mimeType,
      rules,
    );

    let pdfBuffer: Buffer;

    if (detectedType === "pdf") {
      pdfBuffer = fileBuffer;
    } else if (detectedType === "image") {
      pdfBuffer = await this.enqueue(() => this.convertImageToPdf(fileBuffer));
    } else {
      pdfBuffer = await this.enqueue(() =>
        this.convertOfficeToPdf(fileBuffer, extension),
      );
    }

    // Validate generated/uploaded PDF and verify page count & encryption
    const pageCount = await this.validatePdf(pdfBuffer, rules.maxPages);

    return {
      pdfBuffer,
      pageCount,
    };
  }

  /**
   * Validates that PDF is not encrypted and count pages.
   */
  async validatePdf(pdfBuffer: Buffer, maxPages: number): Promise<number> {
    try {
      const pdfDoc = await PDFDocument.load(pdfBuffer, {
        ignoreEncryption: true,
      });

      if (pdfDoc.isEncrypted) {
        throw new AppException(
          ErrorCode.PDF_PROTECTED,
          "Password-protected PDFs are not supported",
        );
      }

      const pageCount = pdfDoc.getPageCount();

      if (pageCount < 1) {
        throw new AppException(
          ErrorCode.UNSUPPORTED_FILE_TYPE,
          "PDF contains no pages",
        );
      }

      if (pageCount > maxPages) {
        throw new AppException(
          ErrorCode.TOO_MANY_PAGES,
          `PDF has ${pageCount} pages, which exceeds the shop limit of ${maxPages} pages`,
        );
      }

      return pageCount;
    } catch (err) {
      if (err instanceof AppException) {
        throw err;
      }
      this.logger.error("Failed to parse PDF");
      throw new AppException(
        ErrorCode.UNSUPPORTED_FILE_TYPE,
        "Failed to parse or validate PDF",
      );
    }
  }

  /**
   * Converts an image to A4 PDF using Sharp + PDF-Lib, with a decoded
   * pixel limit so a small compressed file cannot expand without bound.
   */
  async convertImageToPdf(imageBuffer: Buffer): Promise<Buffer> {
    const limitInputPixels = this.config.maxImagePixels;
    let metadata: sharp.Metadata;
    try {
      metadata = await sharp(imageBuffer, { limitInputPixels }).metadata();
    } catch (err: any) {
      if (String(err?.message ?? "").includes("pixel limit")) {
        throw new AppException(
          ErrorCode.FILE_TOO_LARGE,
          "Image dimensions are too large to process",
          HttpStatus.PAYLOAD_TOO_LARGE,
        );
      }
      throw new AppException(
        ErrorCode.UNSUPPORTED_FILE_TYPE,
        "Failed to read image",
      );
    }

    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (
      width < 1 ||
      height < 1 ||
      width > 20000 ||
      height > 20000 ||
      width * height > limitInputPixels
    ) {
      throw new AppException(
        ErrorCode.FILE_TOO_LARGE,
        "Image dimensions are too large to process",
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    try {
      // Auto-orient according to EXIF and convert to JPEG buffer.
      const processedImage = await sharp(imageBuffer, { limitInputPixels })
        .rotate()
        .jpeg({ quality: 92 })
        .toBuffer();

      const processedMetadata = await sharp(processedImage, {
        limitInputPixels,
      }).metadata();
      const imgWidth = processedMetadata.width || width;
      const imgHeight = processedMetadata.height || height;

      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
      const embeddedJpg = await pdfDoc.embedJpg(processedImage);

      const { drawWidth, drawHeight } = fitImageToA4(
        imgWidth,
        imgHeight,
        metadata.density,
      );

      page.drawImage(embeddedJpg, {
        x: (A4_WIDTH_PT - drawWidth) / 2,
        y: (A4_HEIGHT_PT - drawHeight) / 2,
        width: drawWidth,
        height: drawHeight,
      });

      const pdfBytes = await pdfDoc.save();
      return Buffer.from(pdfBytes);
    } catch (err) {
      if (err instanceof AppException) throw err;
      this.logger.error("Error converting image to PDF");
      throw new AppException(
        ErrorCode.CONVERSION_FAILED,
        "Failed to convert image to PDF",
      );
    }
  }

  /**
   * Converts Office documents using headless LibreOffice in an isolated
   * temporary profile with macros disabled, under a hard timeout.
   */
  async convertOfficeToPdf(
    officeBuffer: Buffer,
    extension: string,
  ): Promise<Buffer> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "chhapai-conv-"));
    const inputPath = path.join(tmpDir, `input${extension}`);
    const expectedPdfPath = path.join(tmpDir, "input.pdf");

    try {
      await fs.writeFile(inputPath, officeBuffer);
      await this.runLibreOffice(inputPath, tmpDir);
      return await fs.readFile(expectedPdfPath);
    } catch (err) {
      if (err instanceof AppException) throw err;
      this.logger.error("LibreOffice conversion failed");
      throw new AppException(
        ErrorCode.CONVERSION_FAILED,
        "Document conversion failed. The file may be corrupt or unsupported.",
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Creates an isolated LibreOffice user profile inside the conversion
   * temp directory with macro security set to the highest level, so a
   * customer document cannot run macros or touch the operator profile.
   */
  private async prepareLibreOfficeProfile(tmpDir: string): Promise<string> {
    const profileDir = path.join(tmpDir, "lo-profile");
    const userDir = path.join(profileDir, "user");
    await fs.mkdir(userDir, { recursive: true });
    const registry = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
      '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>',
      '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacros" oor:op="fuse"><value>true</value></prop></item>',
      "</oor:items>",
      "",
    ].join("\n");
    await fs.writeFile(
      path.join(userDir, "registrymodifications.xcu"),
      registry,
      "utf8",
    );
    return profileDir;
  }

  private libreOfficeCandidates(): string[] {
    if (this.config.libreOfficePath) {
      // Explicit configuration is authoritative: if it is wrong, fail
      // clearly instead of silently using a different binary.
      return [this.config.libreOfficePath];
    }
    if (process.platform === "win32") {
      return [
        "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
        "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
        "soffice",
      ];
    }
    if (process.platform === "darwin") {
      return [
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        "soffice",
        "libreoffice",
      ];
    }
    return [
      "soffice",
      "libreoffice",
      "/usr/bin/soffice",
      "/usr/lib/libreoffice/program/soffice",
      "/opt/libreoffice/program/soffice",
    ];
  }

  private libreOfficeArgs(
    inputPath: string,
    outputDir: string,
    profileDir: string,
  ): string[] {
    const profileUrl = `file:///${profileDir
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}`;
    return [
      `-env:UserInstallation=${profileUrl}`,
      "--headless",
      "--invisible",
      "--nodefault",
      "--nofirststartwizard",
      "--nolockcheck",
      "--nologo",
      "--norestore",
      "--convert-to",
      "pdf",
      "--outdir",
      outputDir,
      inputPath,
    ];
  }

  private subprocessEnv(tmpDir: string): NodeJS.ProcessEnv {
    const passThrough = [
      "PATH",
      "SystemRoot",
      "windir",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "LANG",
      "LC_ALL",
      "TZ",
    ];
    const env: NodeJS.ProcessEnv = {};
    for (const key of passThrough) {
      if (process.env[key]) env[key] = process.env[key];
    }
    env.HOME = tmpDir;
    env.USERPROFILE = tmpDir;
    env.TMPDIR = tmpDir;
    env.TEMP = tmpDir;
    env.TMP = tmpDir;
    return env;
  }

  /**
   * Runs a subprocess with a hard timeout and capped stderr. The process
   * is killed when the timeout expires; this applies to every conversion
   * subprocess, including the opt-in WSL fallback.
   */
  private runSubprocess(
    command: string,
    args: string[],
    tmpDir: string,
  ): Promise<SubprocessResult> {
    return new Promise((resolve) => {
      const proc = spawn(command, args, {
        windowsHide: true,
        env: this.subprocessEnv(tmpDir),
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stderr = "";
      let timedOut = false;
      let settled = false;
      const finish = (result: SubprocessResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill("SIGKILL");
      }, this.config.timeoutMs);

      proc.stderr?.on("data", (data) => {
        if (stderr.length < 65536) {
          stderr += data.toString().slice(0, 65536 - stderr.length);
        }
      });
      proc.stdout?.on("data", () => {});
      proc.on("error", (err) => {
        finish({ code: null, stderr, timedOut, spawnError: err });
      });
      proc.on("close", (code) => {
        finish({ code, stderr, timedOut });
      });
    });
  }

  private async runLibreOffice(
    inputPath: string,
    outputDir: string,
  ): Promise<void> {
    const profileDir = await this.prepareLibreOfficeProfile(outputDir);
    const args = this.libreOfficeArgs(inputPath, outputDir, profileDir);

    let lastFailure = "LibreOffice is not available on this server";
    for (const candidate of this.libreOfficeCandidates()) {
      if (path.isAbsolute(candidate)) {
        try {
          await fs.access(candidate);
        } catch {
          if (this.config.libreOfficePath) {
            throw new AppException(
              ErrorCode.CONVERSION_FAILED,
              "LibreOffice configured by LIBREOFFICE_PATH was not found",
              HttpStatus.SERVICE_UNAVAILABLE,
            );
          }
          continue;
        }
      }

      const result = await this.runSubprocess(candidate, args, outputDir);
      if (!result.spawnError && result.code === 0 && !result.timedOut) {
        return;
      }
      if (result.timedOut) {
        throw new AppException(
          ErrorCode.CONVERSION_FAILED,
          "Document conversion timed out",
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      if (result.spawnError) {
        // Binary not found: try the next candidate.
        lastFailure = "LibreOffice is not available on this server";
        continue;
      }
      // The binary ran and failed: that is a document problem, not a
      // missing binary, so do not retry with other candidates.
      this.logger.warn(
        `LibreOffice exited with code ${result.code}: ${result.stderr.slice(0, 500)}`,
      );
      throw new AppException(
        ErrorCode.CONVERSION_FAILED,
        "Document conversion failed. The file may be corrupt or unsupported.",
      );
    }

    if (this.config.allowWsl && process.platform === "win32") {
      await this.runLibreOfficeWsl(inputPath, outputDir, profileDir);
      return;
    }

    throw new AppException(
      ErrorCode.CONVERSION_FAILED,
      lastFailure,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  /**
   * Opt-in WSL fallback (CONVERSION_ALLOW_WSL=true, Windows only). Bounded
   * by the same subprocess timeout and isolated profile as native runs.
   */
  private async runLibreOfficeWsl(
    inputPath: string,
    outputDir: string,
    profileDir: string,
  ): Promise<void> {
    const toWslPath = (p: string) =>
      p
        .replace(/^([a-zA-Z]):\\/, (_, drive) => `/mnt/${drive.toLowerCase()}/`)
        .replace(/\\/g, "/");

    const args = [
      "-d",
      "Ubuntu",
      "soffice",
      ...this.libreOfficeArgs(
        toWslPath(inputPath),
        toWslPath(outputDir),
        toWslPath(profileDir),
      ),
    ];
    const result = await this.runSubprocess("wsl", args, outputDir);
    if (result.timedOut) {
      throw new AppException(
        ErrorCode.CONVERSION_FAILED,
        "Document conversion timed out",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (result.spawnError || result.code !== 0) {
      throw new AppException(
        ErrorCode.CONVERSION_FAILED,
        "LibreOffice is not available on this server",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
