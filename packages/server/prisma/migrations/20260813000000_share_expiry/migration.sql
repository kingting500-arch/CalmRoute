ALTER TABLE "Trip" ADD COLUMN "shareExpiresAt" TIMESTAMPTZ(3);

-- Preserve currently active links while moving them onto the bounded contract.
-- Newly issued and rotated links receive their expiry from the application.
UPDATE "Trip"
SET "shareExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '30 days'
WHERE "shareToken" IS NOT NULL;

CREATE INDEX "Trip_shareExpiresAt_idx" ON "Trip"("shareExpiresAt");
