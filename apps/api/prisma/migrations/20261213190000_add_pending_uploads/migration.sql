-- Direct-to-storage upload sessions. The browser receives only a signed
-- staging URL and this row id; the staging key itself stays server-side.
CREATE TYPE "PendingUploadStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'EXPIRED');

CREATE TABLE "PendingUpload" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "stagingKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "declaredMime" TEXT NOT NULL,
    "declaredSize" INTEGER NOT NULL,
    "status" "PendingUploadStatus" NOT NULL DEFAULT 'PENDING',
    "uploadId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingUpload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PendingUpload_stagingKey_key" ON "PendingUpload"("stagingKey");
CREATE UNIQUE INDEX "PendingUpload_uploadId_key" ON "PendingUpload"("uploadId");
CREATE INDEX "PendingUpload_shopId_status_expiresAt_idx" ON "PendingUpload"("shopId", "status", "expiresAt");
CREATE INDEX "PendingUpload_status_expiresAt_idx" ON "PendingUpload"("status", "expiresAt");

ALTER TABLE "PendingUpload" ADD CONSTRAINT "PendingUpload_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PendingUpload" ADD CONSTRAINT "PendingUpload_uploadId_fkey"
    FOREIGN KEY ("uploadId") REFERENCES "Upload"("id") ON DELETE SET NULL ON UPDATE CASCADE;
