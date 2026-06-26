ALTER TABLE "Device" ADD COLUMN "blockyClientName" TEXT;
ALTER TABLE "Device" ADD COLUMN "blockyClientIdentifiers" JSONB;
ALTER TABLE "Device" ADD COLUMN "blockyClientIdentifierMode" TEXT NOT NULL DEFAULT 'CLIENT_LOOKUP';

CREATE INDEX "Device_blockyClientIdentifierMode_idx" ON "Device"("blockyClientIdentifierMode");
