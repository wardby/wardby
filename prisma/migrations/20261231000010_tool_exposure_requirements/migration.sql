-- expose_tool acceptRequirements (#701): the tool's declared requirements as its owner accepted
-- them on the exposure. Both nullable; existing exposures have accepted nothing.
ALTER TABLE "ToolExposure" ADD COLUMN "acceptedRequirements" JSONB;
ALTER TABLE "ToolExposure" ADD COLUMN "requirementsAcceptedById" TEXT;
