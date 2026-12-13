-- Additive V2 planning storage. Existing trips, nodes, login and share tokens are untouched.
CREATE TABLE "PlanningSession" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 1,
  "creationKey" TEXT NOT NULL, "creationHash" TEXT NOT NULL,
  "profile" JSONB NOT NULL, "answers" JSONB NOT NULL DEFAULT '[]', "draft" JSONB,
  "draftVersion" INTEGER NOT NULL DEFAULT 0, "acceptedAt" TIMESTAMPTZ(3), "adoptedTripId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlanningSession_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PlanningJob" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "sessionId" TEXT NOT NULL,
  "kind" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL, "inputHash" TEXT NOT NULL,
  "inputVersion" INTEGER NOT NULL, "input" JSONB NOT NULL, "status" TEXT NOT NULL DEFAULT 'queued',
  "stage" TEXT NOT NULL DEFAULT 'waiting', "deadline" TIMESTAMPTZ(3) NOT NULL,
  "leaseUntil" TIMESTAMPTZ(3), "fence" INTEGER NOT NULL DEFAULT 0, "attempts" INTEGER NOT NULL DEFAULT 0,
  "model" TEXT, "usage" JSONB, "errorCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlanningJob_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TripChange" (
  "id" TEXT NOT NULL, "tripId" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL,
  "sourceRevision" INTEGER NOT NULL, "resultRevision" INTEGER,
  "changes" JSONB NOT NULL, "before" JSONB NOT NULL, "undoneAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TripChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PlanningSession_userId_updatedAt_idx" ON "PlanningSession"("userId", "updatedAt");
CREATE UNIQUE INDEX "PlanningSession_userId_creationKey_key" ON "PlanningSession"("userId", "creationKey");
CREATE UNIQUE INDEX "PlanningJob_userId_kind_idempotencyKey_key" ON "PlanningJob"("userId", "kind", "idempotencyKey");
CREATE INDEX "PlanningJob_status_createdAt_idx" ON "PlanningJob"("status", "createdAt");
CREATE INDEX "PlanningJob_userId_createdAt_idx" ON "PlanningJob"("userId", "createdAt");
CREATE INDEX "PlanningJob_sessionId_inputVersion_idx" ON "PlanningJob"("sessionId", "inputVersion");
CREATE UNIQUE INDEX "TripChange_tripId_idempotencyKey_key" ON "TripChange"("tripId", "idempotencyKey");
CREATE INDEX "TripChange_tripId_createdAt_idx" ON "TripChange"("tripId", "createdAt");
ALTER TABLE "PlanningSession" ADD CONSTRAINT "PlanningSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanningJob" ADD CONSTRAINT "PlanningJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanningJob" ADD CONSTRAINT "PlanningJob_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "PlanningSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TripChange" ADD CONSTRAINT "TripChange_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
