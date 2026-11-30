/**
 * The read model behind GET /admin/api/models: the catalog rebuilt from the database alone (shipped
 * entries plus ModelCatalogEntry overrides), with how many agents use each model. Rates pass through
 * as stored: nothing here derives or rounds a rate. `sourceUrl` and `updatedBy` are never read.
 */
import type { PrismaClient } from "#prisma";
import { buildCatalog, rowFromRecord } from "../providers/llm/catalog.js";
import { SHIPPED_CATALOG, SHIPPED_CATALOG_VERSION } from "../providers/llm/catalog-shipped.js";
import type { ResolvedCatalogEntry } from "../providers/llm/catalog-types.js";
import type { AdminModel, AdminModels } from "./models-api-schema.js";
import { LIVE_AGENT } from "../core/live-agent.js";

export async function loadAdminModels(db: PrismaClient): Promise<AdminModels> {
  const [records, counts] = await Promise.all([
    db.modelCatalogEntry.findMany({
      select: {
        provider: true,
        modelId: true,
        enabled: true,
        encoding: true,
        inputPerMTok: true,
        outputPerMTok: true,
        cachedInputPerMTok: true,
        cacheWritePerMTok: true,
        efforts: true,
        thinkingMode: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    db.agent.groupBy({ by: ["model"], where: LIVE_AGENT, _count: { _all: true } }),
  ]);
  // rowFromRecord requires the two provenance strings; they are not read, so an empty stand-in is passed.
  const rows = records.flatMap((r) => rowFromRecord({ ...r, sourceUrl: "", updatedBy: "" }) ?? []);
  const catalog = buildCatalog(SHIPPED_CATALOG, rows, SHIPPED_CATALOG_VERSION);
  const countBy = new Map(counts.map((c) => [c.model, c._count._all]));

  const project = (e: ResolvedCatalogEntry, state: AdminModel["state"]): AdminModel => ({
    provider: e.provider,
    modelId: e.modelId,
    state,
    origin: e.origin,
    shippedDiffers: e.shippedDiffers ?? null,
    encoding: e.encoding,
    inputPerMTok: e.inputPerMTok,
    outputPerMTok: e.outputPerMTok,
    cachedInputPerMTok: e.cachedInputPerMTok,
    cacheWritePerMTok: e.cacheWritePerMTok,
    efforts: [...e.efforts],
    thinkingMode: e.thinkingMode,
    updatedAt: e.origin === "override" ? (e.updatedAt?.toISOString() ?? null) : null,
    agentCount: countBy.get(e.modelId) ?? 0,
  });
  const models = [
    ...catalog.entries().map((e) => project(e, "active")),
    ...catalog.disabledEntries().map((e) => project(e, "disabled")),
  ].sort((a, b) => a.provider.localeCompare(b.provider) || a.modelId.localeCompare(b.modelId));

  const listed = new Set(models.map((m) => m.modelId));
  const unlisted = [...countBy.entries()]
    .filter(([modelId]) => !listed.has(modelId))
    .map(([modelId, agentCount]) => ({ modelId, agentCount }))
    .sort((a, b) => a.modelId.localeCompare(b.modelId));
  return { catalogVersion: SHIPPED_CATALOG_VERSION, models, unlisted };
}
