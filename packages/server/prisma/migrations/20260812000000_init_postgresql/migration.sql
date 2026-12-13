-- Initial production schema for PostgreSQL. This migration intentionally starts
-- from an empty database; the former SQLite development file is not migrated.

CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "openId" TEXT NOT NULL,
    "unionId" TEXT,
    "nickname" TEXT NOT NULL DEFAULT '',
    "avatarUrl" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Trip" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "destination" TEXT NOT NULL DEFAULT '',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "coverImage" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "shareToken" TEXT,
    "comfortScore" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "Trip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripNode" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "location" TEXT NOT NULL DEFAULT '',
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "startTime" TIMESTAMPTZ(3) NOT NULL,
    "endTime" TIMESTAMPTZ(3) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "tripId" TEXT NOT NULL,
    CONSTRAINT "TripNode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripInsightSnapshot" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "tripRevision" INTEGER NOT NULL,
    "inputHash" TEXT NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'complete',
    "core" JSONB NOT NULL,
    "enrichments" JSONB NOT NULL DEFAULT '{}',
    "result" JSONB NOT NULL,
    "expiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TripInsightSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProviderCache" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "requestType" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attribution" JSONB,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProviderCache_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InsightApplication" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InsightApplication_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_openId_key" ON "User"("openId");
CREATE UNIQUE INDEX "User_unionId_key" ON "User"("unionId");
CREATE UNIQUE INDEX "Trip_shareToken_key" ON "Trip"("shareToken");
CREATE INDEX "Trip_userId_idx" ON "Trip"("userId");
CREATE INDEX "Trip_shareToken_idx" ON "Trip"("shareToken");
CREATE INDEX "TripNode_tripId_startTime_sortOrder_idx" ON "TripNode"("tripId", "startTime", "sortOrder");
CREATE UNIQUE INDEX "TripInsightSnapshot_tripId_tripRevision_inputHash_engineVersion_key" ON "TripInsightSnapshot"("tripId", "tripRevision", "inputHash", "engineVersion");
CREATE INDEX "TripInsightSnapshot_tripId_updatedAt_idx" ON "TripInsightSnapshot"("tripId", "updatedAt");
CREATE UNIQUE INDEX "ProviderCache_cacheKey_key" ON "ProviderCache"("cacheKey");
CREATE INDEX "ProviderCache_provider_requestType_expiresAt_idx" ON "ProviderCache"("provider", "requestType", "expiresAt");
CREATE UNIQUE INDEX "InsightApplication_tripId_idempotencyKey_key" ON "InsightApplication"("tripId", "idempotencyKey");
CREATE INDEX "InsightApplication_tripId_createdAt_idx" ON "InsightApplication"("tripId", "createdAt");

ALTER TABLE "Trip" ADD CONSTRAINT "Trip_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TripNode" ADD CONSTRAINT "TripNode_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TripInsightSnapshot" ADD CONSTRAINT "TripInsightSnapshot_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InsightApplication" ADD CONSTRAINT "InsightApplication_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
