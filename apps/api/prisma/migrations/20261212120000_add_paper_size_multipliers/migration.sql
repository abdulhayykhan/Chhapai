-- Paper size price multipliers: A3 and Legal are priced as a multiple of
-- the A4 unit rate. Defaults preserve the standard 2x / 1.5x pricing for
-- existing shops; A4 pricing is unchanged.
ALTER TABLE "Shop" ADD COLUMN "paperSizeMultiplierA3" DECIMAL(8,2) NOT NULL DEFAULT 2.00;
ALTER TABLE "Shop" ADD COLUMN "paperSizeMultiplierLegal" DECIMAL(8,2) NOT NULL DEFAULT 1.50;
