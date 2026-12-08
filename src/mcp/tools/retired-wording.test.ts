/**
 * #721 R16 review-2 I5': MCP tool descriptions (and the refusal texts they quote) use the current step wording, never
 * the phrases 3.1 and the "the team" ruling retired. An assistant reading get_document looks for what the description
 * says; a retired phrase makes it misread the state. Help keeps them only as search aliases ("earlier wording").
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RETIRED = [
  "With <agent>",
  "<router> started",
  "Handed off",
  "is already working",
  "already started <agent>",
  "Sent to the team",
  "Handed to <router>",
  "ran and started no agent",
] as const;

const dir = fileURLToPath(new URL(".", import.meta.url));
const sources = [
  ...readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
    .map((f) => [`mcp/tools/${f}`, readFileSync(`${dir}${f}`, "utf8")] as const),
  [
    "core/documents/finish.ts",
    readFileSync(new URL("../../core/documents/finish.ts", import.meta.url), "utf8"),
  ] as const,
];

describe("MCP descriptions use the current wording (#721 R16 review-2 I5')", () => {
  it.each(RETIRED)("no tool description says %s", (phrase) => {
    const hits = sources.filter(([, text]) => text.includes(phrase)).map(([name]) => name);
    expect(hits).toEqual([]);
  });

  it("a hand-off refusal covers a refused hand-off too, not only a run that started no agent", () => {
    const finish = sources.find(([n]) => n === "core/documents/finish.ts")![1];
    expect(finish).not.toContain("whose router's run started no agent is handed");
  });
});
