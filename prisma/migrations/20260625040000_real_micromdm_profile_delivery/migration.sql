-- Track real MicroMDM managed-profile command delivery for device setup.
ALTER TABLE "Device" ADD COLUMN "dnsPayloadCommandUuid" TEXT;
ALTER TABLE "Device" ADD COLUMN "webClipCommandUuid" TEXT;
ALTER TABLE "Device" ADD COLUMN "setupError" TEXT;
ALTER TABLE "Device" ADD COLUMN "lastMdmPushAt" DATETIME;
