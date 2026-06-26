-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_DeviceCategoryPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "blocklistUrls" JSONB,
    "syncedToAdGuard" BOOLEAN NOT NULL DEFAULT false,
    "syncMessage" TEXT,
    "createdById" TEXT,
    "lastSyncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DeviceCategoryPolicy_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceCategoryPolicy_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "FilterCategory" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceCategoryPolicy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_DeviceCategoryPolicy" ("categoryId", "createdAt", "createdById", "deviceId", "enabled", "id", "lastSyncedAt", "updatedAt") SELECT "categoryId", "createdAt", "createdById", "deviceId", "enabled", "id", "lastSyncedAt", "updatedAt" FROM "DeviceCategoryPolicy";
DROP TABLE "DeviceCategoryPolicy";
ALTER TABLE "new_DeviceCategoryPolicy" RENAME TO "DeviceCategoryPolicy";
CREATE INDEX "DeviceCategoryPolicy_deviceId_enabled_idx" ON "DeviceCategoryPolicy"("deviceId", "enabled");
CREATE INDEX "DeviceCategoryPolicy_categoryId_enabled_idx" ON "DeviceCategoryPolicy"("categoryId", "enabled");
CREATE INDEX "DeviceCategoryPolicy_createdById_idx" ON "DeviceCategoryPolicy"("createdById");
CREATE UNIQUE INDEX "DeviceCategoryPolicy_deviceId_categoryId_key" ON "DeviceCategoryPolicy"("deviceId", "categoryId");

UPDATE "DeviceCategoryPolicy"
SET
    "blocklistUrls" = NULL,
    "syncedToAdGuard" = false,
    "syncMessage" = 'Pending AdGuard blocklist subscription sync.'
WHERE "enabled" = true;

UPDATE "FilterCategory"
SET
    "cachedDomains" = NULL,
    "cachedDomainCount" = 0,
    "lastSyncedAt" = NULL;

DELETE FROM "WebsitePolicyRule"
WHERE "source" = 'SYSTEM'
  AND "note" LIKE 'Category block:%';

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
