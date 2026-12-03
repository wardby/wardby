// @vitest-environment jsdom
/** Shared lists (children, rule order, property and attribute order): a page applies only its own changes. */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { boxChange, mergeList, sameBoxContent } from "./read.js";

const list = (items: string[]) => {
  const doc = new Y.Doc();
  const a = doc.getArray<string>("l");
  a.push(items);
  return a;
};

describe("mergeList", () => {
  it("adds this page's new item and keeps one someone else added meanwhile", () => {
    const a = list(["a", "b", "X", "c"]);
    expect(mergeList(a, ["a", "b", "c"], ["a", "b", "c", "D"])).toBe(true);
    expect(a.toArray()).toEqual(["a", "b", "X", "c", "D"]);
  });

  it("removes only what this page removed", () => {
    const a = list(["a", "b", "X", "c"]);
    mergeList(a, ["a", "b", "c"], ["a", "c"]);
    expect(a.toArray()).toEqual(["a", "X", "c"]);
  });

  it("moves what this page moved, leaving someone else's addition", () => {
    const a = list(["a", "b", "X", "c"]);
    mergeList(a, ["a", "b", "c"], ["c", "a", "b"]);
    expect(a.toArray()).toEqual(["c", "a", "b", "X"]);
  });

  it("a duplicate placed after its original lands after it, wherever the original is now", () => {
    const a = list(["X", "a", "b", "c"]);
    mergeList(a, ["a", "b", "c"], ["a", "b", "b2", "c"]);
    expect(a.toArray()).toEqual(["X", "a", "b", "b2", "c"]);
  });

  it("without a base, the list becomes this page's", () => {
    const a = list(["a", "b"]);
    mergeList(a, undefined, ["b", "c"]);
    expect(a.toArray()).toEqual(["b", "c"]);
  });

  it("two pages changing one list at once both keep their changes", () => {
    const one = new Y.Doc();
    one.getArray<string>("l").push(["p1", "p2", "p3"]);
    const two = new Y.Doc();
    Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
    // Ann duplicates p1 (her view: p1 p1c p2 p3); Bo duplicates p3 (p1 p2 p3 p3c), at the same moment.
    mergeList(one.getArray<string>("l"), ["p1", "p2", "p3"], ["p1", "p1c", "p2", "p3"]);
    mergeList(two.getArray<string>("l"), ["p1", "p2", "p3"], ["p1", "p2", "p3", "p3c"]);
    Y.applyUpdate(one, Y.encodeStateAsUpdate(two));
    Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
    for (const d of [one, two]) expect(d.getArray<string>("l").toArray()).toEqual(["p1", "p1c", "p2", "p3", "p3c"]);
    // Then Ann, whose page has not shown Bo's copy yet, adds another: Bo's copy stays.
    mergeList(one.getArray<string>("l"), ["p1", "p1c", "p2", "p3"], ["p1", "p1c", "p2", "p2c", "p3"]);
    expect(one.getArray<string>("l").toArray()).toEqual(["p1", "p1c", "p2", "p2c", "p3", "p3c"]);
  });
});

/** The P4x44 paragraph (a board's text box with a line break and the file's own line breaks and indentation). */
const P = "Little Fern Coffee is small on purpose — a handful of tables,";
const REST =
  "a reading\n        nook by the window, and a kitchen that starts baking before the sun is up.\n        The kettle's always on, and so is the oven.";

describe("boxChange: a closed box's own change, merged into the live copy", () => {
  it("P4x44: the box as the browser has it (GrapesJS's id and attributes on its <br>, a typed &nbsp;) against GrapesJS's model of it sends nothing, so another person's word stays", () => {
    // Bo's box as closed (the canvas DOM), the live copy with Ann's word typed meanwhile, and GrapesJS's model of Bo's box.
    const base = `${P}<br id="iinb7o" data-gjs-type="default" draggable="true">${REST}&nbsp; B7x1`;
    const live = `${P}<br/>${REST} A7x1 B7x1`;
    const page = `${P}<br/>${REST}  B7x1`;
    expect(boxChange(base, live, page)).toBeNull();
  });

  it("sends nothing when the box differs from what the page saw only in &nbsp; vs a space (another person's words stay)", () => {
    expect(boxChange("C2x1&nbsp; B2x1", "C2x1&nbsp; A2x1 B2x1", "C2x1  B2x1")).toBeNull();
    expect(boxChange("C2x1\u00a0 B2x1", "C2x1\u00a0 A2x1 B2x1", "C2x1  B2x1")).toBeNull();
  });

  it("sends nothing when the box differs only in <br> vs <br/> (another person's words stay)", () => {
    expect(boxChange("L1<br>L2", "L1 ANN<br>L2", "L1<br/>L2")).toBeNull();
    expect(boxChange("L1<br>L2", "L1 ANN<br>L2", "L1<br />L2")).toBeNull();
  });

  it("still sends a real change of this page's: an added character or an added space", () => {
    expect(boxChange("one two three", "one two three ANN", "one TWO three")).toBe("one TWO three ANN");
    expect(boxChange(`${P}<br>${REST}`, `${P}<br>${REST}`, `${P}<br/>${REST}!`)).toBe(`${P}<br/>${REST}!`);
    expect(boxChange("a b", "a b", "a  b")).toBe("a  b");
    expect(boxChange("a&nbsp;b", "a&nbsp;b ANN", "a c")).not.toBeNull();
  });

  it("writes the page's box whole when there is nothing to merge with", () => {
    expect(boxChange(undefined, "anything", "page")).toBe("page");
    expect(boxChange("same", "same", "same text")).toBe("same text");
  });
});

describe("sameBoxContent", () => {
  it("is the same content written two ways: entities, void tags, attribute order and quoting, GrapesJS's own marks", () => {
    expect(sameBoxContent("a &amp; b", "a & b")).toBe(true);
    expect(sameBoxContent("a&nbsp; b<br>c", "a  b<br/>c")).toBe(true);
    // GrapesJS's canvas copy of an element (its data-gjs-* mark) against the model's form of it.
    expect(
      sameBoxContent(
        '<b class="x gjs-selected" id="iab12" data-gjs-type="default" draggable="true" contenteditable="false">w</b>',
        "<b class='x'>w</b>",
      ),
    ).toBe(true);
    expect(sameBoxContent('<a href="#x" title="t">w</a>', "<a title='t' href='#x'>w</a>")).toBe(true);
  });

  it("is different content: a character, a visible space, whitespace in <pre>, a tag, an attribute, an owned id", () => {
    expect(sameBoxContent("a b", "a c")).toBe(false);
    expect(sameBoxContent("a b", "a  b")).toBe(false);
    expect(sameBoxContent("a b", "a b ")).toBe(false);
    expect(sameBoxContent("<pre>a  b</pre>", "<pre>a b</pre>")).toBe(false);
    expect(sameBoxContent("a<br>b", "a<p>b</p>")).toBe(false);
    expect(sameBoxContent('<a href="#x">w</a>', '<a href="#y">w</a>')).toBe(false);
    expect(sameBoxContent('<span id="one">w</span>', '<span id="two">w</span>')).toBe(false);
  });

  it("counts edits made through the model on an element inside the box: an id it gains, a set attribute, nested text", () => {
    // Styling an inline element: GrapesJS gives it an id, written in the model's form (no canvas mark).
    expect(sameBoxContent("a <b>word</b> c", 'a <b id="i8xq2">word</b> c')).toBe(false);
    expect(boxChange("a <b>word</b> c", "a <b>word</b> c ANN", 'a <b id="i8xq2">word</b> c')).not.toBeNull();
    // An attribute GrapesJS also uses in its canvas, set on the model's form.
    expect(sameBoxContent("a <b>w</b>", 'a <b contenteditable="false">w</b>')).toBe(false);
    expect(sameBoxContent("a <b>w</b>", 'a <b draggable="true">w</b>')).toBe(false);
    expect(sameBoxContent('a <b class="x">w</b>', 'a <b class="x gjs-note">w</b>')).toBe(false);
    // A change of text deep inside inline elements.
    expect(sameBoxContent("<b><i>a</i></b>", "<b><i>b</i></b>")).toBe(false);
    expect(boxChange("<b><i>a</i></b>", "<b><i>a</i></b> ANN", "<b><i>b</i></b>")).not.toBeNull();
  });
});
