PRAGMA foreign_keys=OFF;

CREATE TABLE "Device_next" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerUserId" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL,
    "deviceCode" TEXT NOT NULL,
    "enrollmentToken" TEXT NOT NULL,
    "serialNumber" TEXT,
    "udid" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'iOS',
    "adguardClientName" TEXT,
    "adguardClientId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Device_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "Device_next" (
    "id",
    "ownerUserId",
    "deviceName",
    "deviceCode",
    "enrollmentToken",
    "serialNumber",
    "udid",
    "platform",
    "adguardClientName",
    "adguardClientId",
    "status",
    "createdAt",
    "updatedAt"
)
SELECT
    "id",
    "ownerUserId",
    "deviceName",
    "deviceCode",
    "enrollmentToken",
    "serialNumber",
    "udid",
    "platform",
    "adguardClientName",
    "adguardClientId",
    "status",
    "createdAt",
    "updatedAt"
FROM "Device";

DROP TABLE "Device";
ALTER TABLE "Device_next" RENAME TO "Device";

CREATE UNIQUE INDEX "Device_deviceCode_key" ON "Device"("deviceCode");
CREATE UNIQUE INDEX "Device_enrollmentToken_key" ON "Device"("enrollmentToken");
CREATE UNIQUE INDEX "Device_serialNumber_key" ON "Device"("serialNumber");
CREATE UNIQUE INDEX "Device_udid_key" ON "Device"("udid");
CREATE UNIQUE INDEX "Device_adguardClientId_key" ON "Device"("adguardClientId");
CREATE INDEX "Device_ownerUserId_status_idx" ON "Device"("ownerUserId", "status");

PRAGMA foreign_keys=ON;
