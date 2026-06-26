-- CreateTable
CREATE TABLE "DnsPolicyChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DnsPolicyChange_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_DnsQuery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "isUserFacing" BOOLEAN NOT NULL DEFAULT false,
    "isRequestable" BOOLEAN NOT NULL DEFAULT false,
    "blockReason" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "clientName" TEXT,
    "deviceCode" TEXT,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DnsQuery_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_DnsQuery" ("deviceId", "domain", "id", "reason", "status", "timestamp") SELECT "deviceId", "domain", "id", "reason", "status", "timestamp" FROM "DnsQuery";
DROP TABLE "DnsQuery";
ALTER TABLE "new_DnsQuery" RENAME TO "DnsQuery";
CREATE INDEX "DnsQuery_deviceId_timestamp_idx" ON "DnsQuery"("deviceId", "timestamp");
CREATE INDEX "DnsQuery_domain_status_idx" ON "DnsQuery"("domain", "status");
CREATE INDEX "DnsQuery_isRequestable_status_timestamp_idx" ON "DnsQuery"("isRequestable", "status", "timestamp");
CREATE INDEX "DnsQuery_blockReason_timestamp_idx" ON "DnsQuery"("blockReason", "timestamp");
CREATE INDEX "DnsQuery_status_timestamp_idx" ON "DnsQuery"("status", "timestamp");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "DnsPolicyChange_deviceId_domain_idx" ON "DnsPolicyChange"("deviceId", "domain");

-- CreateIndex
CREATE INDEX "DnsPolicyChange_action_status_createdAt_idx" ON "DnsPolicyChange"("action", "status", "createdAt");
