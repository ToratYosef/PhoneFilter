-- Add per-client category rule cache and enforcement mode
CREATE TABLE "CategoryBlocklistSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "categoryName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "lastFetchedAt" DATETIME,
    "contentHash" TEXT,
    "domainCount" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "CategoryBlocklistSource_categoryName_url_key" ON "CategoryBlocklistSource"("categoryName", "url");
CREATE INDEX "CategoryBlocklistSource_categoryName_enabled_idx" ON "CategoryBlocklistSource"("categoryName", "enabled");
CREATE INDEX "CategoryBlocklistSource_url_idx" ON "CategoryBlocklistSource"("url");

CREATE TABLE "CategoryDomainCache" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "categoryName" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "CategoryDomainCache_categoryName_domain_sourceUrl_key" ON "CategoryDomainCache"("categoryName", "domain", "sourceUrl");
CREATE INDEX "CategoryDomainCache_categoryName_domain_idx" ON "CategoryDomainCache"("categoryName", "domain");
CREATE INDEX "CategoryDomainCache_sourceUrl_idx" ON "CategoryDomainCache"("sourceUrl");

ALTER TABLE "DeviceCategoryPolicy" ADD COLUMN "categoryName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "DeviceCategoryPolicy" ADD COLUMN "enforcementMode" TEXT NOT NULL DEFAULT 'PER_CLIENT_RULES';

UPDATE "DeviceCategoryPolicy"
SET "categoryName" = COALESCE(
    (SELECT "name" FROM "FilterCategory" WHERE "FilterCategory"."id" = "DeviceCategoryPolicy"."categoryId"),
    "categoryName"
)
WHERE "categoryName" = '';

CREATE UNIQUE INDEX "DeviceCategoryPolicy_deviceId_categoryName_key" ON "DeviceCategoryPolicy"("deviceId", "categoryName");
CREATE INDEX "DeviceCategoryPolicy_categoryName_enabled_idx" ON "DeviceCategoryPolicy"("categoryName", "enabled");
