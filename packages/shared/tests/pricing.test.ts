import { describe, it, expect } from "vitest";
import {
  calcQuote,
  getPaperSizeMultiplier,
  getUnitRate,
  ShopRates,
} from "../src/pricing.js";
import { ColorMode, PaperSize, Sides } from "../src/enums.js";

const mockRates: ShopRates = {
  rateBwSingle: 5,
  rateBwDouble: 4,
  rateColorSingle: 30,
  rateColorDouble: 25,
};

describe("pricing & calcQuote", () => {
  it("correctly selects unit rate based on mode and sides", () => {
    expect(getUnitRate(mockRates, ColorMode.BW, Sides.SINGLE)).toBe(5);
    expect(getUnitRate(mockRates, ColorMode.BW, Sides.DOUBLE)).toBe(4);
    expect(getUnitRate(mockRates, ColorMode.COLOR, Sides.SINGLE)).toBe(30);
    expect(getUnitRate(mockRates, ColorMode.COLOR, Sides.DOUBLE)).toBe(25);
  });

  it("calculates PRD example: 10 pages, 2 copies, B/W single at 5 PKR gives 100 PKR", () => {
    const result = calcQuote({
      totalPages: 10,
      copies: 2,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      rates: mockRates,
    });

    expect(result.pagesPerCopy).toBe(10);
    expect(result.printedPages).toBe(20);
    expect(result.unitRate).toBe(5);
    expect(result.calculatedAmount).toBe(100);
  });

  it("calculates B/W double sided correctly", () => {
    const result = calcQuote({
      totalPages: 10,
      copies: 2,
      colorMode: ColorMode.BW,
      sides: Sides.DOUBLE,
      rates: mockRates,
    });

    expect(result.pagesPerCopy).toBe(10);
    expect(result.printedPages).toBe(20);
    expect(result.unitRate).toBe(4);
    expect(result.calculatedAmount).toBe(80);
  });

  it("applies page range to calculation", () => {
    const result = calcQuote({
      totalPages: 10,
      copies: 2,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      pageRange: "1-3,5",
      rates: mockRates,
    });

    // 4 pages per copy * 2 copies = 8 printed pages
    expect(result.pagesPerCopy).toBe(4);
    expect(result.printedPages).toBe(8);
    expect(result.calculatedAmount).toBe(40);
  });

  it("handles fractional rates with integer paisa ceiling", () => {
    const fractionalRates: ShopRates = {
      rateBwSingle: 3.5,
      rateBwDouble: 2.75,
      rateColorSingle: 25,
      rateColorDouble: 20,
    };

    // 3 pages * 3.5 = 10.5 => ceil is 11 PKR
    const result = calcQuote({
      totalPages: 3,
      copies: 1,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      rates: fractionalRates,
    });

    expect(result.calculatedAmount).toBe(11);
  });

  it("rejects copies outside 1 to 100 range", () => {
    expect(() =>
      calcQuote({
        totalPages: 5,
        copies: 0,
        colorMode: ColorMode.BW,
        sides: Sides.SINGLE,
        rates: mockRates,
      }),
    ).toThrow();

    expect(() =>
      calcQuote({
        totalPages: 5,
        copies: 101,
        colorMode: ColorMode.BW,
        sides: Sides.SINGLE,
        rates: mockRates,
      }),
    ).toThrow();
  });
});

describe("paper size pricing", () => {
  it("keeps A4 pricing unchanged with a multiplier of 1", () => {
    const result = calcQuote({
      totalPages: 10,
      copies: 2,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      paperSize: PaperSize.A4,
      rates: { ...mockRates, paperSizeMultiplierA3: 3 },
    });
    expect(result.paperSizeMultiplier).toBe(1);
    expect(result.unitRate).toBe(5);
    expect(result.calculatedAmount).toBe(100);
  });

  it("defaults A3 to 2x and Legal to 1.5x when shop has no multipliers", () => {
    expect(getPaperSizeMultiplier(mockRates, PaperSize.A3)).toBe(2);
    expect(getPaperSizeMultiplier(mockRates, PaperSize.LEGAL)).toBe(1.5);
    expect(getPaperSizeMultiplier(mockRates, PaperSize.A4)).toBe(1);

    const a3 = calcQuote({
      totalPages: 10,
      copies: 1,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      paperSize: PaperSize.A3,
      rates: mockRates,
    });
    expect(a3.unitRate).toBe(10);
    expect(a3.calculatedAmount).toBe(100);

    const legal = calcQuote({
      totalPages: 10,
      copies: 1,
      colorMode: ColorMode.COLOR,
      sides: Sides.DOUBLE,
      paperSize: PaperSize.LEGAL,
      rates: mockRates,
    });
    expect(legal.unitRate).toBe(37.5);
    expect(legal.calculatedAmount).toBe(375);
  });

  it("uses shop configured multipliers", () => {
    const rates: ShopRates = {
      ...mockRates,
      paperSizeMultiplierA3: 2.5,
      paperSizeMultiplierLegal: 1.25,
    };
    expect(getUnitRate(rates, ColorMode.BW, Sides.SINGLE, PaperSize.A3)).toBe(
      12.5,
    );
    const result = calcQuote({
      totalPages: 4,
      copies: 2,
      colorMode: ColorMode.BW,
      sides: Sides.DOUBLE,
      paperSize: PaperSize.LEGAL,
      rates,
    });
    // 8 printed pages * 4 PKR * 1.25 = 40 PKR
    expect(result.calculatedAmount).toBe(40);
    expect(result.paperSize).toBe(PaperSize.LEGAL);
  });

  it("keeps exact paisa maths with fractional rate and multiplier", () => {
    const rates: ShopRates = {
      rateBwSingle: 3.33,
      rateBwDouble: 2.75,
      rateColorSingle: 25,
      rateColorDouble: 20,
      paperSizeMultiplierLegal: 1.5,
    };
    const result = calcQuote({
      totalPages: 1,
      copies: 1,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      paperSize: PaperSize.LEGAL,
      rates,
    });
    // 3.33 * 1.5 = 4.995 PKR, ceiling is 5 PKR
    expect(result.calculatedAmount).toBe(5);
  });

  it("rejects invalid multipliers", () => {
    for (const bad of [0, -1, Number.NaN, 11]) {
      expect(() =>
        calcQuote({
          totalPages: 1,
          copies: 1,
          colorMode: ColorMode.BW,
          sides: Sides.SINGLE,
          paperSize: PaperSize.A3,
          rates: { ...mockRates, paperSizeMultiplierA3: bad },
        }),
      ).toThrow();
    }
  });
});
