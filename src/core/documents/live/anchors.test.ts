import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { keepStoredForm, LIVE_ANCHORS, readLiveAnchors, reanchorByQuote, repointRestoredAnchors } from "./anchors.js";

/** A page and the server, kept in step by updates (the server never sees the page's undo links). */
function pageAndServer() {
  const page = new Y.Doc();
  const server = new Y.Doc();
  page.on("update", (u: Uint8Array) => Y.applyUpdate(server, u));
  const p = new Y.XmlElement("paragraph");
  page.getXmlFragment("default").insert(0, [p]);
  const t = new Y.XmlText();
  p.insert(0, [t]);
  t.insert(0, "Who runs the morning shift in the first week?");
  return { page, server, t };
}
const anchor = (page: Y.Doc, t: Y.XmlText, word: string) => {
  const at = t.toString().indexOf(word);
  page.getMap(LIVE_ANCHORS).set("thread-1", {
    from: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, at)),
    to: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, at + word.length)),
  });
};
const quoteOn = (doc: Y.Doc) => {
  const r = readLiveAnchors(doc).get("thread-1");
  return typeof r === "object" ? r.quote : r;
};

describe("repointRestoredAnchors", () => {
  it("a comment whose words an undo brought back reads them again on the server", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "morning shift");
    const undo = new Y.UndoManager(t, { captureTimeout: 0 });
    const at = t.toString().indexOf("the morning");
    t.delete(at, "the morning shift ".length);
    expect(quoteOn(server)).toBe("gone");
    undo.undo();
    expect(t.toString()).toContain("morning shift");
    expect(quoteOn(server)).toBe("gone"); // the server cannot tell the restored words are the same ones
    expect(repointRestoredAnchors(page)).toBe(1);
    expect(quoteOn(server)).toBe("morning shift");
  });

  it("leaves positions alone when nothing was restored", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "first week");
    t.insert(0, "New words. ");
    expect(repointRestoredAnchors(page)).toBe(0);
    expect(quoteOn(server)).toBe("first week");
  });

  it("words deleted and not brought back stay gone", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "first week");
    t.delete(t.toString().indexOf("first week"), "first week".length);
    expect(repointRestoredAnchors(page)).toBe(0);
    expect(quoteOn(server)).toBe("gone");
  });
});

describe("reanchorByQuote", () => {
  const reading = (doc: Y.Doc) => readLiveAnchors(doc).get("thread-1");
  it("finds words re-created in place (deleted and written back the same) and anchors on them again", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "morning shift");
    const before = reading(server);
    // Something rewrites the paragraph's text with the same text (one change).
    page.transact(() => {
      const s = t.toString();
      t.delete(0, s.length);
      t.insert(0, s);
    });
    expect(quoteOn(server)).toBe("gone");
    const again = reanchorByQuote(server, before as never);
    expect(again).toBeTruthy();
    server.getMap(LIVE_ANCHORS).set("thread-1", again);
    expect(quoteOn(server)).toBe("morning shift");
  });

  it("does not find words that were really deleted", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "morning shift");
    const before = reading(server);
    t.delete(t.toString().indexOf("morning shift"), "morning shift".length);
    expect(reanchorByQuote(server, before as never)).toBeNull();
  });

  it("needs the words' context: the same words elsewhere with other words around them are not taken", () => {
    const { page, server, t } = pageAndServer();
    anchor(page, t, "first week");
    const before = reading(server);
    page.transact(() => {
      t.delete(0, t.length);
      t.insert(0, "Nothing about the first week here, only other words entirely.");
    });
    expect(reanchorByQuote(server, before as never)).toBeNull();
  });
});

describe("keepStoredForm", () => {
  const read = { type: "text" as const, quote: "flowchart LR\nA --> C", prefix: "", suffix: "" };

  it("keeps a diagram thread's block and shape hints on the new reading", () => {
    expect(
      keepStoredForm({ type: "text", quote: "x", prefix: "", suffix: "", block: "diagram", node: "B" }, read),
    ).toEqual({
      ...read,
      block: "diagram",
      node: "B",
    });
    expect(keepStoredForm({ type: "text", quote: "x", prefix: "", suffix: "", block: "diagram" }, read)).toEqual({
      ...read,
      block: "diagram",
    });
  });

  it("adds nothing to a plain thread, and copes with no stored anchor", () => {
    expect(keepStoredForm({ type: "text", quote: "x", prefix: "", suffix: "" }, read)).toBe(read);
    expect(keepStoredForm(null, read)).toBe(read);
  });
});

describe("live readings keep line breaks as the plain text does", () => {
  it("a quote across a code block's lines keeps them, with each line's spacing collapsed", () => {
    const doc = new Y.Doc();
    const block = new Y.XmlElement("codeBlock");
    doc.getXmlFragment("default").insert(0, [block]);
    const t = new Y.XmlText();
    block.insert(0, [t]);
    const source = "flowchart LR\n  A[Write]   -->  B\n\n  B --> C";
    t.insert(0, source);
    doc.getMap(LIVE_ANCHORS).set("t1", {
      from: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, 0)),
      to: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, source.length)),
    });
    expect(readLiveAnchors(doc).get("t1")).toMatchObject({ quote: "flowchart LR\nA[Write] --> B\nB --> C" });
  });
});
