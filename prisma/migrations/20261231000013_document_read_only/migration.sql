-- A document people may not edit on the page (agents and MCP still publish).
ALTER TABLE "Document" ADD COLUMN "readOnly" BOOLEAN NOT NULL DEFAULT false;
