/** documentId's alias id (#721 change 7 item 2): one rule for every tool. */
import { describe, expect, it } from "vitest";
import { normalizeDocumentIdArgs, withIdAlias } from "./document-id-alias.js";

const schema = {
  type: "object",
  properties: { documentId: { type: "string" }, versionNumber: { type: "number" } },
  required: ["documentId"],
};

describe("documentId's alias id", () => {
  it("adds id to the schema and leaves requiring one of them to the call", () => {
    const out = withIdAlias(schema) as typeof schema & { properties: Record<string, unknown> };
    expect(Object.keys(out.properties)).toEqual(["documentId", "versionNumber", "id"]);
    expect(out.required).toEqual([]);
    // A tool without documentId, or with its own id, is left as it is.
    const other = { type: "object", properties: { id: { type: "string" }, documentId: { type: "string" } } };
    expect(withIdAlias(other)).toBe(other);
  });

  it("takes id as documentId, the same value twice, and refuses two different ones", () => {
    expect(normalizeDocumentIdArgs(schema, { id: "d1" })).toEqual({ documentId: "d1" });
    expect(normalizeDocumentIdArgs(schema, { id: "d1", documentId: "d1" })).toEqual({ documentId: "d1" });
    expect(() => normalizeDocumentIdArgs(schema, { id: "d1", documentId: "d2" })).toThrow(
      "document_id_argument_invalid: give documentId or its alias id, not both with different values",
    );
  });

  it("names the expected key for a missing or unknown one, never a value", () => {
    expect(() => normalizeDocumentIdArgs(schema, {})).toThrow(
      "document_id_argument_invalid: documentId is required (id is accepted as its alias)",
    );
    let message = "";
    try {
      normalizeDocumentIdArgs(schema, { doc: "s3cret-value" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe(
      'document_id_argument_invalid: unknown argument "doc"; this tool takes documentId (or id), versionNumber',
    );
    expect(message).not.toContain("s3cret-value");
  });
});
