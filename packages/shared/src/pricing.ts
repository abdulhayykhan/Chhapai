import { ColorMode, PaperSize, Sides } from "./enums.js";
import { parsePageRange } from "./page-range.js";

export interface ShopRates {
  rateBwSingle: number;
  rateBwDouble: number;
  rateColorSingle: number;
  rateColorDouble: number;
  /**
   * Price multiplier applied to the A4 unit rate for A3 paper.
   * Optional for backwards compatibility; defaults to 2.
   */
  paperSizeMultiplierA3?: number;
  /**
   * Price multiplier applied to the A4 unit rate for Legal paper.
   * Optional for backwards compatibility; defaults to 1.5.
   */
  paperSizeMultiplierLegal?: number;
}

export const DEFAULT_PAPER_SIZE_MULTIPLIER_A3 = 2;
export const DEFAULT_PAPER_SIZE_MULTIPLIER_LEGAL = 1.5;

export interface QuoteInput {
  totalPages: number;
  copies: number;
  colorMode: ColorMode;
  sides: Sides;
  pageRange?: string | null;
  /** Defaults to A4, which always uses a multiplier of 1. */
  paperSize?: PaperSize;
  rates: ShopRates;
}

export interface QuoteResult {
  pagesPerCopy: number;
  printedPages: number;
  /** Effective per-page rate in PKR after the paper size multiplier. */
  unitRate: number;
  calculatedAmount: number;
  paperSize: PaperSize;
  paperSizeMultiplier: number;
}

function validateMultiplier(value: number, paperSize: PaperSize): number {
  if (!Number.isFinite(value) || value <= 0 || value > 10) {
    throw new Error(
      `Paper size multiplier for ${paperSize} must be greater than 0 and at most 10`,
    );
  }
  return value;
}

/**
 * Returns the price multiplier for a paper size. A4 is always 1 so existing
 * A4 pricing is unchanged. A3 and Legal fall back to the shop defaults
 * (2 and 1.5) when a shop has not configured its own multipliers.
 */
export function getPaperSizeMultiplier(
  rates: ShopRates,
  paperSize: PaperSize = PaperSize.A4,
): number {
  switch (paperSize) {
    case PaperSize.A3:
      return validateMultiplier(
        rates.paperSizeMultiplierA3 ?? DEFAULT_PAPER_SIZE_MULTIPLIER_A3,
        paperSize,
      );
    case PaperSize.LEGAL:
      return validateMultiplier(
        rates.paperSizeMultiplierLegal ?? DEFAULT_PAPER_SIZE_MULTIPLIER_LEGAL,
        paperSize,
      );
    case PaperSize.A4:
    default:
      return 1;
  }
}

/**
 * Returns the unit rate (PKR per content page) based on color mode, sides
 * and paper size.
 */
export function getUnitRate(
  rates: ShopRates,
  colorMode: ColorMode,
  sides: Sides,
  paperSize: PaperSize = PaperSize.A4,
): number {
  const baseRate =
    colorMode === ColorMode.BW
      ? sides === Sides.SINGLE
        ? rates.rateBwSingle
        : rates.rateBwDouble
      : sides === Sides.SINGLE
        ? rates.rateColorSingle
        : rates.rateColorDouble;
  const multiplier = getPaperSizeMultiplier(rates, paperSize);
  // Round to paisa for display and for the Decimal(8,2) unitRate column.
  return Math.round(baseRate * multiplier * 100) / 100;
}

/**
 * Calculates a print job quote according to Section 8 of the PRD:
 * - Copies: integer 1 to 100
 * - printedPages = pagesPerCopy * copies
 * - calculatedAmount = ceil(printedPages * baseRate * paperMultiplier)
 *   in whole PKR, computed with integer maths so fractional rates and
 *   multipliers do not lose paisa to floating point rounding:
 *   ceil(printedPages * round(baseRate * 100) * round(multiplier * 100) / 10000)
 *   For A4 (multiplier 1) this is exactly the original formula.
 */
export function calcQuote(input: QuoteInput): QuoteResult {
  const { totalPages, copies, colorMode, sides, pageRange, rates } = input;
  const paperSize = input.paperSize ?? PaperSize.A4;

  if (!Number.isInteger(copies) || copies < 1 || copies > 100) {
    throw new Error("Copies must be an integer between 1 and 100");
  }

  const { pagesPerCopy } = parsePageRange(pageRange, totalPages);
  const printedPages = pagesPerCopy * copies;
  const baseRate = getUnitRate(rates, colorMode, sides, PaperSize.A4);
  const paperSizeMultiplier = getPaperSizeMultiplier(rates, paperSize);
  const unitRate = getUnitRate(rates, colorMode, sides, paperSize);

  const paisaRate = Math.round(baseRate * 100);
  const multiplierHundredths = Math.round(paperSizeMultiplier * 100);
  const calculatedAmount = Math.ceil(
    (printedPages * paisaRate * multiplierHundredths) / 10000,
  );

  return {
    pagesPerCopy,
    printedPages,
    unitRate,
    calculatedAmount,
    paperSize,
    paperSizeMultiplier,
  };
}
