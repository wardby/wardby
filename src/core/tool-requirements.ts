/**
 * What a tool declares it needs (`requires`) and how to test it (`probe`). A declaration is a request:
 * it grants nothing until the agent owner accepts it on attach_tool (acceptRequirements), and only
 * the accepted-and-still-declared part is ever honoured (`requirementsWithin`).
 */
import { z } from "zod";
import { validateParams } from "../sandbox/zod-params.js";

const MAX_ITEMS = 20;
const MAX_NAME_CHARS = 128;
const MAX_PREFIX_BYTES = 1024;

// A bare hostname: no "*", scheme, port, path or IP-looking shortcut beyond what a DNS name allows.
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

const secretName = z.string().min(1).max(MAX_NAME_CHARS);
const host = z
  .string()
  .transform((v) => v.toLowerCase())
  .refine((v) => HOSTNAME.test(v), "must be a bare hostname (no '*', scheme, port or path)");
const datastorePrefix = z
  .string()
  .refine((v) => Buffer.byteLength(v, "utf8") <= MAX_PREFIX_BYTES, `must be at most ${MAX_PREFIX_BYTES} UTF-8 bytes`);

export const ToolRequirementsSchema = z
  .object({
    secrets: z.array(secretName).max(MAX_ITEMS).default([]),
    hosts: z.array(host).max(MAX_ITEMS).default([]),
    datastorePrefixes: z.array(datastorePrefix).max(MAX_ITEMS).default([]),
  })
  .strict();

export type ToolRequirements = z.infer<typeof ToolRequirementsSchema>;

export const ToolProbeSchema = z.object({ args: z.record(z.string(), z.json()) }).strict();

export type ToolProbe = z.infer<typeof ToolProbeSchema>;

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();

/** Sorted, deduplicated, so two declarations compare equal when they ask for the same things. */
export function normalizeRequirements(value: ToolRequirements): ToolRequirements {
  return {
    secrets: sortedUnique(value.secrets),
    hosts: sortedUnique(value.hosts),
    datastorePrefixes: sortedUnique(value.datastorePrefixes),
  };
}

/** A stored `requires` / `acceptedRequirements` column read back: malformed or absent data is "nothing". */
export function readRequirements(value: unknown): ToolRequirements {
  const parsed = ToolRequirementsSchema.safeParse(value ?? {});
  return normalizeRequirements(parsed.success ? parsed.data : { secrets: [], hosts: [], datastorePrefixes: [] });
}

/** The part of `current` that `accepted` also lists: what a widened declaration still may not use. */
export function requirementsWithin(current: ToolRequirements, accepted: ToolRequirements): ToolRequirements {
  const keep = (a: readonly string[], b: readonly string[]) => a.filter((item) => b.includes(item));
  return normalizeRequirements({
    secrets: keep(current.secrets, accepted.secrets),
    hosts: keep(current.hosts, accepted.hosts),
    datastorePrefixes: keep(current.datastorePrefixes, accepted.datastorePrefixes),
  });
}

/** Messages of a failed parse, for a 400. */
export function issueMessages(error: z.ZodError): string {
  return error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
}

/** Whether the probe's args satisfy the tool's own paramsZod; `message` names the problem when not. */
export async function validateProbeArgs(
  paramsZod: string,
  args: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await validateParams(paramsZod, args);
  return result.ok ? { ok: true } : { ok: false, message: result.errorMessage };
}
