import { ErrorCode } from "./enums.js";

export class InvalidPageRangeError extends Error {
  public readonly code = ErrorCode.INVALID_PAGE_RANGE;
  constructor(message = "Invalid page range") {
    super(message);
    this.name = "InvalidPageRangeError";
  }
}

export interface ParsedPageRange {
  pages: number[];
  pagesPerCopy: number;
}

// Page numbers must be plain unsigned decimal integers. This deliberately
// rejects forms Number() would otherwise accept, such as "0x5" (hex),
// "1e1" (exponent), "+5" (sign), "5.0" (fraction) and "" (empty).
const DECIMAL_PAGE = /^\d+$/;

function parsePageNumber(raw: string, segment: string): number {
  const token = raw.trim();
  if (!DECIMAL_PAGE.test(token) || token.length > 9) {
    throw new InvalidPageRangeError(
      `Page numbers must be plain decimal integers: ${segment}`,
    );
  }
  const value = Number.parseInt(token, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new InvalidPageRangeError(
      `Page numbers must be positive integers: ${segment}`,
    );
  }
  return value;
}

/**
 * Parses a page range string according to Section 8 of the PRD:
 * - Empty / null / undefined means all pages.
 * - Otherwise comma-separated pages or ranges (e.g. "1-3,5,8-10").
 * - A single-page range such as "5-5" is valid and selects page 5.
 * - Page numbers are plain decimal integers only (no hex, exponent,
 *   sign or fraction forms).
 * - Must be 1-based, strictly ascending, no overlaps, within totalPages.
 * - Any violation throws InvalidPageRangeError.
 */
export function parsePageRange(
  input: string | null | undefined,
  totalPages: number,
): ParsedPageRange {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    throw new InvalidPageRangeError("Total pages must be a positive integer");
  }

  if (!input || input.trim() === "") {
    const pages = Array.from({ length: totalPages }, (_, i) => i + 1);
    return {
      pages,
      pagesPerCopy: totalPages,
    };
  }

  const trimmed = input.trim();
  const parts = trimmed.split(",");
  const selectedPages: number[] = [];
  let lastPage = 0;

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) {
      throw new InvalidPageRangeError("Empty range segment");
    }

    if (part.includes("-")) {
      const rangeParts = part.split("-");
      if (rangeParts.length !== 2) {
        throw new InvalidPageRangeError(`Malformed range: ${part}`);
      }

      const start = parsePageNumber(rangeParts[0], part);
      const end = parsePageNumber(rangeParts[1], part);

      if (start > end) {
        throw new InvalidPageRangeError(
          `Range start must not be greater than end: ${part}`,
        );
      }

      if (end > totalPages) {
        throw new InvalidPageRangeError(
          `Range end ${end} exceeds total pages ${totalPages}`,
        );
      }

      if (start <= lastPage) {
        throw new InvalidPageRangeError(
          `Page segments must be strictly ascending and non-overlapping: ${part}`,
        );
      }

      for (let p = start; p <= end; p++) {
        selectedPages.push(p);
      }
      lastPage = end;
    } else {
      const page = parsePageNumber(part, part);

      if (page > totalPages) {
        throw new InvalidPageRangeError(
          `Page ${page} exceeds total pages ${totalPages}`,
        );
      }

      if (page <= lastPage) {
        throw new InvalidPageRangeError(
          `Pages must be strictly ascending and non-overlapping: ${part}`,
        );
      }

      selectedPages.push(page);
      lastPage = page;
    }
  }

  return {
    pages: selectedPages,
    pagesPerCopy: selectedPages.length,
  };
}
