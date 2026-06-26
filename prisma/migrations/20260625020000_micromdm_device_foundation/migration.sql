-- Add MicroMDM-facing device fields while keeping the existing Apple MDM fields.
ALTER TABLE "Device" ADD COLUMN "mdmProvider" TEXT DEFAULT 'micromdm';
ALTER TABLE "Device" ADD COLUMN "mdmEnrollmentStatus" TEXT NOT NULL DEFAULT 'UNENROLLED';
ALTER TABLE "Device" ADD COLUMN "mdmPushMagic" TEXT;
ALTER TABLE "Device" ADD COLUMN "mdmToken" TEXT;
ALTER TABLE "Device" ADD COLUMN "mdmLastCheckIn" DATETIME;

-- Add provider-neutral command metadata.
ALTER TABLE "MdmCommand" ADD COLUMN "commandType" TEXT;
ALTER TABLE "MdmCommand" ADD COLUMN "response" JSONB;

CREATE INDEX "Device_mdmProvider_mdmEnrollmentStatus_idx" ON "Device"("mdmProvider", "mdmEnrollmentStatus");
