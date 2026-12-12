import { describe, it, expect, beforeEach } from "vitest";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {
  ConversionService,
  fitImageToA4,
  inspectOoxmlZip,
  resolveConversionConfig,
} from "../src/conversion/conversion.service.js";
import { ErrorCode } from "@chhapai/shared";
import { AppException } from "../src/common/exceptions/app.exception.js";

describe("ConversionService (M2 Acceptance)", () => {
  let conversionService: ConversionService;

  beforeEach(() => {
    conversionService = new ConversionService();
  });

  it("validates and extracts pages from a real valid PDF", async () => {
    // Generate real 3-page PDF in memory
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const pdfBytes = await doc.save();
    const pdfBuffer = Buffer.from(pdfBytes);

    const result = await conversionService.processToPdf(
      pdfBuffer,
      "test.pdf",
      "application/pdf",
      {
        maxFileMb: 25,
        maxPages: 10,
      },
    );

    expect(result.pageCount).toBe(3);
    expect(result.pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("converts a JPG image to a valid A4 PDF", async () => {
    // Generate real 100x100 red JPG in memory
    const jpgBuffer = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .jpeg()
      .toBuffer();

    const result = await conversionService.processToPdf(
      jpgBuffer,
      "photo.jpg",
      "image/jpeg",
      {
        maxFileMb: 25,
        maxPages: 10,
      },
    );

    expect(result.pageCount).toBe(1);
    expect(result.pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Verify it is a valid PDF readable by PDFDocument
    const loadedPdf = await PDFDocument.load(result.pdfBuffer);
    expect(loadedPdf.getPageCount()).toBe(1);
    const page = loadedPdf.getPage(0);
    // A4 width and height
    expect(page.getWidth()).toBeCloseTo(595.28, 1);
    expect(page.getHeight()).toBeCloseTo(841.89, 1);
  });

  it("converts a PNG image to a valid A4 PDF", async () => {
    const pngBuffer = await sharp({
      create: {
        width: 200,
        height: 150,
        channels: 4,
        background: { r: 0, g: 128, b: 255, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const result = await conversionService.processToPdf(
      pngBuffer,
      "graphic.png",
      "image/png",
      {
        maxFileMb: 25,
        maxPages: 10,
      },
    );

    expect(result.pageCount).toBe(1);
    expect(result.pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("rejects files exceeding maxFileMb with FILE_TOO_LARGE", async () => {
    const fakeLargeBuffer = Buffer.alloc(3 * 1024 * 1024); // 3MB

    expect(() =>
      conversionService.validateFile(
        fakeLargeBuffer,
        "big.pdf",
        "application/pdf",
        {
          maxFileMb: 2, // limit 2MB
          maxPages: 10,
        },
      ),
    ).toThrowError(AppException);

    try {
      conversionService.validateFile(
        fakeLargeBuffer,
        "big.pdf",
        "application/pdf",
        {
          maxFileMb: 2,
          maxPages: 10,
        },
      );
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.FILE_TOO_LARGE);
    }
  });

  it("rejects files with invalid signatures with UNSUPPORTED_FILE_TYPE", () => {
    const fakeBuffer = Buffer.from("this is not a valid pdf or image");

    expect(() =>
      conversionService.validateFile(
        fakeBuffer,
        "fake.pdf",
        "application/pdf",
        {
          maxFileMb: 25,
          maxPages: 10,
        },
      ),
    ).toThrowError(AppException);

    try {
      conversionService.validateFile(
        fakeBuffer,
        "fake.pdf",
        "application/pdf",
        {
          maxFileMb: 25,
          maxPages: 10,
        },
      );
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.UNSUPPORTED_FILE_TYPE);
    }
  });

  it("rejects PDF exceeding maxPages limit with TOO_MANY_PAGES", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 5; i++) {
      doc.addPage([595, 842]);
    }
    const pdfBytes = await doc.save();

    await expect(
      conversionService.validatePdf(Buffer.from(pdfBytes), 3), // limit 3 pages
    ).rejects.toThrowError(AppException);

    try {
      await conversionService.validatePdf(Buffer.from(pdfBytes), 3);
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.TOO_MANY_PAGES);
    }
  });
});

describe("ConversionService hardening", () => {
  // Minimal stored (uncompressed) zip builder for OOXML fixtures.
  function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
      const name = Buffer.from(entry.name, "utf8");
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt32LE(entry.data.length, 18);
      local.writeUInt32LE(entry.data.length, 22);
      local.writeUInt16LE(name.length, 26);
      localParts.push(local, name, entry.data);

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt32LE(entry.data.length, 20);
      central.writeUInt32LE(entry.data.length, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      centralParts.push(central, name);
      offset += 30 + name.length + entry.data.length;
    }
    const centralSize = centralParts.reduce(
      (sum, part) => sum + part.length,
      0,
    );
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, ...centralParts, eocd]);
  }

  function docxBuffer(extra: Array<{ name: string; data: Buffer }> = []) {
    return buildZip([
      { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
      { name: "word/document.xml", data: Buffer.from("<document/>") },
      ...extra,
    ]);
  }

  it("accepts a structurally valid DOCX package", () => {
    const service = new ConversionService();
    const result = service.validateFile(docxBuffer(), "a.docx", "", {
      maxFileMb: 25,
      maxPages: 10,
    });
    expect(result.detectedType).toBe("office");
    expect(inspectOoxmlZip(docxBuffer(), ".docx").entryCount).toBe(2);
  });

  it("rejects OOXML packages missing required parts", () => {
    const service = new ConversionService();
    const notDocx = buildZip([
      { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
      { name: "xl/workbook.xml", data: Buffer.from("<workbook/>") },
    ]);
    expect(() =>
      service.validateFile(notDocx, "a.docx", "", {
        maxFileMb: 25,
        maxPages: 10,
      }),
    ).toThrowError(AppException);
  });

  it("rejects zip bombs by uncompressed size and entry count", () => {
    // Central directory claims a huge uncompressed part.
    const bomb = docxBuffer();
    const centralOffset = bomb.readUInt32LE(bomb.length - 22 + 16);
    bomb.writeUInt32LE(200 * 1024 * 1024, centralOffset + 24);
    expect(() => inspectOoxmlZip(bomb, ".docx")).toThrowError(AppException);

    const many = docxBuffer(
      Array.from({ length: 6000 }, (_, i) => ({
        name: `word/part-${i}.xml`,
        data: Buffer.from("x"),
      })),
    );
    expect(() => inspectOoxmlZip(many, ".docx")).toThrowError(AppException);
  });

  it("rejects mismatched office signatures", () => {
    const service = new ConversionService();
    // Zip package with a legacy .doc name, and CFB with a .docx name.
    expect(() =>
      service.validateFile(docxBuffer(), "a.doc", "", {
        maxFileMb: 25,
        maxPages: 10,
      }),
    ).toThrowError(AppException);
    const cfb = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]);
    expect(() =>
      service.validateFile(cfb, "a.docx", "", {
        maxFileMb: 25,
        maxPages: 10,
      }),
    ).toThrowError(AppException);
    expect(
      service.validateFile(cfb, "a.doc", "", { maxFileMb: 25, maxPages: 10 })
        .detectedType,
    ).toBe("office");
  });

  it("bounds the conversion queue with a 503 CONVERSION_BUSY", async () => {
    const previous = process.env.CONVERSION_MAX_QUEUE;
    process.env.CONVERSION_MAX_QUEUE = "1";
    try {
      const service = new ConversionService();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      (service as any).convertOfficeToPdf = async () => {
        await gate;
        const doc = await PDFDocument.create();
        doc.addPage([595, 842]);
        return Buffer.from(await doc.save());
      };
      const rules = { maxFileMb: 25, maxPages: 10 };
      const first = service.processToPdf(docxBuffer(), "a.docx", "", rules);
      const second = service.processToPdf(docxBuffer(), "b.docx", "", rules);
      await expect(
        service.processToPdf(docxBuffer(), "c.docx", "", rules),
      ).rejects.toMatchObject({ code: ErrorCode.CONVERSION_BUSY });
      release();
      await expect(first).resolves.toMatchObject({ pageCount: 1 });
      await expect(second).resolves.toMatchObject({ pageCount: 1 });
    } finally {
      if (previous === undefined) delete process.env.CONVERSION_MAX_QUEUE;
      else process.env.CONVERSION_MAX_QUEUE = previous;
    }
  });

  it("fails clearly when LIBREOFFICE_PATH points nowhere", async () => {
    const previous = process.env.LIBREOFFICE_PATH;
    process.env.LIBREOFFICE_PATH = "/nonexistent/soffice";
    try {
      const service = new ConversionService();
      const err: any = await service
        .convertOfficeToPdf(docxBuffer(), ".docx")
        .catch((e) => e);
      expect(err.code).toBe(ErrorCode.CONVERSION_FAILED);
      expect(err.getStatus()).toBe(503);
      expect(err.message).toContain("LIBREOFFICE_PATH");
    } finally {
      if (previous === undefined) delete process.env.LIBREOFFICE_PATH;
      else process.env.LIBREOFFICE_PATH = previous;
    }
  });

  it("resolves conversion config with safe defaults and validation", () => {
    expect(resolveConversionConfig({})).toMatchObject({
      maxQueueSize: 5,
      timeoutMs: 60000,
      allowWsl: false,
    });
    expect(
      resolveConversionConfig({
        CONVERSION_MAX_QUEUE: "2",
        CONVERSION_ALLOW_WSL: "true",
      }),
    ).toMatchObject({ maxQueueSize: 2, allowWsl: true });
    expect(() =>
      resolveConversionConfig({ CONVERSION_TIMEOUT_MS: "0" }),
    ).toThrow("CONVERSION_TIMEOUT_MS");
  });

  it("fits images by DPI without absurd upscaling of tiny images", () => {
    // 100x100 at 72 DPI is 100pt natural and stays near natural size
    // (72 effective DPI cap), not blown up to fill the page.
    const tiny = fitImageToA4(100, 100, 72);
    expect(tiny.drawWidth).toBeCloseTo(100, 5);
    expect(tiny.drawWidth).toBeLessThan(555);
    // 300 DPI scan: 2480x3508 natural A4, fits inside margins.
    const scan = fitImageToA4(2480, 3508, 300);
    expect(scan.drawWidth).toBeLessThanOrEqual(555.28 + 0.01);
    expect(scan.drawHeight).toBeLessThanOrEqual(801.89 + 0.01);
    // No density: assume 96 DPI screenshot, scale down to margins.
    const shot = fitImageToA4(1920, 1080, undefined);
    expect(shot.drawWidth).toBeCloseTo(555.28, 1);
  });

  it("rejects images beyond the decoded pixel limit", async () => {
    const previous = process.env.IMAGE_MAX_PIXELS;
    process.env.IMAGE_MAX_PIXELS = "10000";
    try {
      const service = new ConversionService();
      const jpg = await sharp({
        create: {
          width: 200,
          height: 200,
          channels: 3,
          background: { r: 0, g: 0, b: 0 },
        },
      })
        .jpeg()
        .toBuffer();
      const err: any = await service.convertImageToPdf(jpg).catch((e) => e);
      expect(err.code).toBe(ErrorCode.FILE_TOO_LARGE);
    } finally {
      if (previous === undefined) delete process.env.IMAGE_MAX_PIXELS;
      else process.env.IMAGE_MAX_PIXELS = previous;
    }
  });
});
