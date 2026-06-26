-- CreateTable
CREATE TABLE "FilterCategory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "approxDomainCount" INTEGER NOT NULL DEFAULT 0,
    "cachedDomains" JSONB,
    "sourceMetadata" JSONB,
    "cachedDomainCount" INTEGER NOT NULL DEFAULT 0,
    "lastSyncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "DeviceCategoryPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "lastSyncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "DeviceCategoryPolicy_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceCategoryPolicy_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "FilterCategory" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeviceCategoryPolicy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "FilterCategory_key_key" ON "FilterCategory"("key");

-- CreateIndex
CREATE INDEX "FilterCategory_key_idx" ON "FilterCategory"("key");

-- CreateIndex
CREATE INDEX "DeviceCategoryPolicy_deviceId_enabled_idx" ON "DeviceCategoryPolicy"("deviceId", "enabled");

-- CreateIndex
CREATE INDEX "DeviceCategoryPolicy_categoryId_enabled_idx" ON "DeviceCategoryPolicy"("categoryId", "enabled");

-- CreateIndex
CREATE INDEX "DeviceCategoryPolicy_createdById_idx" ON "DeviceCategoryPolicy"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceCategoryPolicy_deviceId_categoryId_key" ON "DeviceCategoryPolicy"("deviceId", "categoryId");
