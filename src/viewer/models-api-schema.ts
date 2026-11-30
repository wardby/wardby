/**
 * The shape of GET /admin/api/models. Kept apart from api-schema.ts: no app-level auth, so not in the
 * published OpenAPI document. Rates are exactly as stored or shipped, never computed. Never carries
 * `updatedBy` or `sourceUrl`.
 */
import { z } from "zod";

export const AdminModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  state: z.enum(["active", "disabled"]),
  origin: z.enum(["shipped", "override"]),
  /** An override of a shipped model: whether it differs from the shipped entry; null otherwise. */
  shippedDiffers: z.boolean().nullable(),
  encoding: z.string(),
  inputPerMTok: z.number(),
  outputPerMTok: z.number(),
  cachedInputPerMTok: z.number(),
  cacheWritePerMTok: z.number(),
  efforts: z.array(z.string()),
  thinkingMode: z.string(),
  /** Overrides only. */
  updatedAt: z.string().nullable(),
  agentCount: z.number().int(),
});

export const AdminModelsSchema = z.object({
  catalogVersion: z.string(),
  models: z.array(AdminModelSchema),
  /** Models agents use that are in no catalog entry. */
  unlisted: z.array(z.object({ modelId: z.string(), agentCount: z.number().int() })),
});

export type AdminModel = z.infer<typeof AdminModelSchema>;
export type AdminModels = z.infer<typeof AdminModelsSchema>;
