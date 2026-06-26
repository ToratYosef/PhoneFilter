-- CreateTable
CREATE TABLE "WebsitePolicyRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scope" TEXT NOT NULL,
    "userId" TEXT,
    "deviceId" TEXT,
    "domain" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ADMIN',
    "note" TEXT,
    "syncStatus" TEXT NOT NULL DEFAULT 'QUEUED',
    "syncMessage" TEXT,
    "lastSyncedAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WebsitePolicyRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WebsitePolicyRule_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WebsitePolicyRule_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AppDomainMapping" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppDomainMapping_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "WebsitePolicyRule_scope_action_idx" ON "WebsitePolicyRule"("scope", "action");

-- CreateIndex
CREATE INDEX "WebsitePolicyRule_domain_action_idx" ON "WebsitePolicyRule"("domain", "action");

-- CreateIndex
CREATE INDEX "WebsitePolicyRule_userId_idx" ON "WebsitePolicyRule"("userId");

-- CreateIndex
CREATE INDEX "WebsitePolicyRule_deviceId_idx" ON "WebsitePolicyRule"("deviceId");

-- CreateIndex
CREATE INDEX "WebsitePolicyRule_source_idx" ON "WebsitePolicyRule"("source");

-- CreateIndex
CREATE INDEX "AppDomainMapping_domain_idx" ON "AppDomainMapping"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "AppDomainMapping_appId_domain_key" ON "AppDomainMapping"("appId", "domain");
