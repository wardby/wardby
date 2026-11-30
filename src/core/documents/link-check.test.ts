import { describe, expect, it } from "vitest";
import { linkWarnings } from "./link-check.js";
import { markdownFormat } from "./formats/markdown.js";

const ID = "cmx0pf0pz0007a3sq46s6uxv1";

describe("linkWarnings", () => {
  it("warns about placeholder hosts and full addresses of a Wardby page, without echoing them", () => {
    const md = [
      `[Wireframes](https://www.example.com/${ID})`,
      "<https://docs.example.org/x> and https://site.example/y",
      `[Epic](https://wardby.acme.io/d/${ID})`,
    ].join("\n\n");
    const w = linkWarnings(md);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({
      kind: "link",
      message: expect.stringMatching(/^3 links point to a placeholder address/),
    });
    expect(w[1]).toMatchObject({ kind: "link", message: expect.stringMatching(/^1 link uses a full address/) });
    expect(JSON.stringify(w)).not.toContain(ID);
    expect(JSON.stringify(w)).not.toContain("acme");
  });

  it("is quiet for page paths, other sites and links inside code", () => {
    const md = [
      `[Wireframes](/d/${ID})`,
      "[Docs](https://docs.acme.io/guide) and https://myexample.com/x",
      "`https://www.example.com/x`",
      "```\nhttps://www.example.com/y\n```",
    ].join("\n\n");
    expect(linkWarnings(md)).toEqual([]);
  });

  it("comes back from saving Markdown", () => {
    const out = markdownFormat.prepare({ format: "markdown", markdown: "[x](https://example.com/a)" }, []);
    expect(out.warnings).toEqual([expect.objectContaining({ kind: "link" })]);
  });
});
