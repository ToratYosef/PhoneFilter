-- Add app identity metadata for MDM enforcement.
ALTER TABLE "App" ADD COLUMN "appStoreId" TEXT;

-- Add device MDM enrollment and APNs state.
ALTER TABLE "Device" ADD COLUMN "mdmEnrolled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Device" ADD COLUMN "supervised" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Device" ADD COLUMN "mdmTopic" TEXT;
ALTER TABLE "Device" ADD COLUMN "pushMagic" TEXT;
ALTER TABLE "Device" ADD COLUMN "deviceToken" TEXT;
ALTER TABLE "Device" ADD COLUMN "unlockToken" TEXT;
ALTER TABLE "Device" ADD COLUMN "lastMdmCheckIn" DATETIME;
ALTER TABLE "Device" ADD COLUMN "lastMdmPush" DATETIME;
ALTER TABLE "Device" ADD COLUMN "mdmStatus" TEXT NOT NULL DEFAULT 'UNENROLLED';

-- Track MDM commands sent or queued per device.
CREATE TABLE "MdmCommand" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "commandUuid" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "payload" JSONB,
    "error" TEXT,
    "sentAt" DATETIME,
    "acknowledgedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MdmCommand_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "App_appStoreId_key" ON "App"("appStoreId");
CREATE INDEX "Device_mdmEnrolled_supervised_mdmStatus_idx" ON "Device"("mdmEnrolled", "supervised", "mdmStatus");
CREATE UNIQUE INDEX "MdmCommand_commandUuid_key" ON "MdmCommand"("commandUuid");
CREATE INDEX "MdmCommand_deviceId_status_createdAt_idx" ON "MdmCommand"("deviceId", "status", "createdAt");
CREATE INDEX "MdmCommand_type_status_idx" ON "MdmCommand"("type", "status");
