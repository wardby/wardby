/**
 * Exact-value redaction of one JSON record's every string (keys too) and secret-holding numbers, for every
 * stored or handed-over transcript (recorder.ts, the Gemini worker). Imports only the shared redactor, so
 * the worker image can carry it.
 */
import { REDACTED, redactSecrets } from "../redact.js";

/**
 * Redacts every string leaf of one JSON record, then re-serialises it. Redacting the serialised line
 * instead lets token patterns consume JSON escapes (the Bearer pattern eats the backslash of `\"`).
 */
export function redactJsonLine(line: string, secrets: readonly string[]): string {
  return JSON.stringify(redactJsonValue(parseNumbersAsSource(line, secrets), secrets));
}

type SourceReviver = (key: string, value: unknown, context: { source?: string }) => unknown;

const NUMERIC = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * Parses one record, replacing any number that holds a secret (a digits-only value written as a
 * JSON number) with the marker. Checks the source text and the numeric value: the sanitiser has
 * already re-serialised the record, so a number too long for a double arrives rounded.
 */
function parseNumbersAsSource(line: string, secrets: readonly string[]): unknown {
  const numericSecrets = secrets.filter((secret) => NUMERIC.test(secret)).map(Number);
  const reviver: SourceReviver = (_key, value, context) => {
    if (typeof value !== "number") return value;
    const source = context.source ?? String(value);
    if (redactSecrets(source, secrets) !== source || numericSecrets.includes(value)) return REDACTED;
    return value;
  };
  return JSON.parse(line, reviver as Parameters<typeof JSON.parse>[1]) as unknown;
}

function redactJsonValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, secrets));
  if (value !== null && typeof value === "object") {
    // A null-prototype object keeps a "__proto__" key as data.
    const out = Object.create(null) as Record<string, unknown>;
    for (const [key, item] of Object.entries(value)) out[redactSecrets(key, secrets)] = redactJsonValue(item, secrets);
    return out;
  }
  return value;
}
