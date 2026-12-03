-- MCP server health: when the last check finished and its fixed failure code (null when it passed).
ALTER TABLE "McpServer" ADD COLUMN "healthCheckedAt" TIMESTAMP(3);
ALTER TABLE "McpServer" ADD COLUMN "healthError" TEXT;
