import { z } from "zod";
import { MAX_CONTEXT_CHARS, MAX_QUOTE_CHARS } from "./limits.js";

/** The longest diagram shape id an anchor keeps (src/web/app/diagram-shapes.ts MAX_SHAPE_ID). */
export const MAX_SHAPE_ID = 128;

const schema = z.object({
  type: z.literal("text"),
  quote: z.string().min(1).max(MAX_QUOTE_CHARS),
  prefix: z.string().max(MAX_CONTEXT_CHARS),
  suffix: z.string().max(MAX_CONTEXT_CHARS),
  /**
   * What the quote stands for, when it is not just words: "diagram" is a whole Mermaid diagram, its quote the
   * diagram's source (the code block's text, as the plain text has it). Located and kept current like any quote;
   * the hint only says how to show and name it.
   */
  block: z.literal("diagram").optional(),
  /**
   * With block "diagram": one shape of the diagram, by its id in the source (a flowchart node, a state, a class, an
   * entity); the quote is where the source writes it (`B{Reviewed?}`). Without it the thread is on the whole diagram.
   */
  node: z
    .string()
    .min(1)
    .max(MAX_SHAPE_ID)
    .regex(/^[^\s<>"'`]+$/)
    .optional(),
});

export type TextAnchor = z.infer<typeof schema>;

export function parseTextAnchor(value: unknown): TextAnchor {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error("comment_anchor_invalid");
  return r.data;
}

/** How agents and tools name an anchor: the quoted words, or the diagram by its first line. */
export function textAnchorLabel(a: TextAnchor): string {
  if (a.block === "diagram" && a.node)
    return `the diagram shape ${JSON.stringify(a.quote)} (id ${JSON.stringify(a.node)})`;
  if (a.block === "diagram") {
    const first = a.quote.split("\n")[0].trim();
    const more = a.quote.includes("\n") || first.length > 60;
    return `the diagram starting ${JSON.stringify(first.slice(0, 60))}${more ? "…" : ""}`;
  }
  return `the text ${JSON.stringify(a.quote)}`;
}

/** Finds the anchor's quote in plain text, preferring the occurrence whose surrounding context matches. */
export function locateAnchor(text: string, a: TextAnchor): { start: number; end: number } | null {
  let best: { start: number; score: number } | null = null;
  for (let i = text.indexOf(a.quote); i >= 0; i = text.indexOf(a.quote, i + 1)) {
    const before = text.slice(Math.max(0, i - a.prefix.length), i);
    const after = text.slice(i + a.quote.length, i + a.quote.length + a.suffix.length);
    const score =
      (before === a.prefix ? 2 : before.endsWith(a.prefix.slice(-8)) ? 1 : 0) +
      (after === a.suffix ? 2 : after.startsWith(a.suffix.slice(0, 8)) ? 1 : 0);
    if (!best || score > best.score) best = { start: i, score };
  }
  return best ? { start: best.start, end: best.start + a.quote.length } : null;
}
