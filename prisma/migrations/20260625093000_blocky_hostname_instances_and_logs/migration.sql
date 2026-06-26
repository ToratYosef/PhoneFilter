ALTER TABLE "Device" ADD COLUMN "blockyInstanceHostname" TEXT;
ALTER TABLE "Device" ADD COLUMN "blockyInstancePort" INTEGER;
ALTER TABLE "Device" ADD COLUMN "blockyInstanceConfigPath" TEXT;
ALTER TABLE "Device" ADD COLUMN "blockyInstanceLogPath" TEXT;
ALTER TABLE "Device" ADD COLUMN "blockyLogLastImportedAt" DATETIME;
ALTER TABLE "Device" ADD COLUMN "blockyLogImportError" TEXT;

ALTER TABLE "DnsQuery" ADD COLUMN "importKey" TEXT;
ALTER TABLE "DnsQuery" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'phonefilter';

CREATE UNIQUE INDEX "Device_blockyInstanceHostname_key" ON "Device"("blockyInstanceHostname");
CREATE UNIQUE INDEX "Device_blockyInstancePort_key" ON "Device"("blockyInstancePort");
CREATE INDEX "Device_blockyInstanceHostname_idx" ON "Device"("blockyInstanceHostname");
CREATE UNIQUE INDEX "DnsQuery_importKey_key" ON "DnsQuery"("importKey");
CREATE INDEX "DnsQuery_source_timestamp_idx" ON "DnsQuery"("source", "timestamp");
