-- PostgreSQL truncated the original index name at 63 bytes. Match the Prisma
-- generated name without dropping the existing index or changing uniqueness.
ALTER INDEX IF EXISTS "TripInsightSnapshot_tripId_tripRevision_inputHash_engineVersion"
    RENAME TO "TripInsightSnapshot_tripId_tripRevision_inputHash_engineVer_key";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "createdIpHash" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'guest',
ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "locale" TEXT NOT NULL DEFAULT 'zh-CN',
ADD COLUMN     "recoveryHash" TEXT,
ALTER COLUMN "openId" DROP NOT NULL;

-- Preexisting accounts signed in through WeChat.
UPDATE "User" SET "kind" = 'wechat' WHERE "openId" IS NOT NULL;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "origin" TEXT NOT NULL DEFAULT 'custom';

-- CreateTable
CREATE TABLE "TripOptimization" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "pace" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'zh-CN',
    "engineSource" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "beforeSnapshot" JSONB NOT NULL,
    "afterSnapshot" JSONB NOT NULL,
    "proof" JSONB NOT NULL,
    "appliedOps" JSONB NOT NULL,
    "reasons" JSONB NOT NULL,
    "verifiedReasons" JSONB NOT NULL,
    "progress" JSONB NOT NULL DEFAULT '[]',
    "acceptedAt" TIMESTAMPTZ(3),
    "undoneAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TripOptimization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiCall" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "tripId" TEXT,
    "task" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "degradedReason" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportDraft" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rawText" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'zh-CN',
    "source" TEXT NOT NULL,
    "extracted" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ImportDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TripOptimization_tripId_createdAt_idx" ON "TripOptimization"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "TripOptimization_userId_idx" ON "TripOptimization"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TripOptimization_tripId_idempotencyKey_key" ON "TripOptimization"("tripId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AiCall_createdAt_idx" ON "AiCall"("createdAt");

-- CreateIndex
CREATE INDEX "AiCall_userId_idx" ON "AiCall"("userId");

-- CreateIndex
CREATE INDEX "AiCall_tripId_idx" ON "AiCall"("tripId");

-- CreateIndex
CREATE INDEX "ImportDraft_userId_createdAt_idx" ON "ImportDraft"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ImportDraft_expiresAt_idx" ON "ImportDraft"("expiresAt");

-- CreateIndex
CREATE INDEX "User_createdIpHash_createdAt_idx" ON "User"("createdIpHash", "createdAt");

-- AddForeignKey
ALTER TABLE "TripOptimization" ADD CONSTRAINT "TripOptimization_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripOptimization" ADD CONSTRAINT "TripOptimization_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiCall" ADD CONSTRAINT "AiCall_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiCall" ADD CONSTRAINT "AiCall_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportDraft" ADD CONSTRAINT "ImportDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
