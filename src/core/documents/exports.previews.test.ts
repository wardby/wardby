import { describe, expect, it } from "vitest";
import { MAX_PUBLISH_PREVIEWS, renderBoardPreviews, type Renderer } from "./exports.js";

const design = (n: number) => {
  const boards = Array.from({ length: n }, (_, i) => ({
    id: `b${i}`,
    name: `B${i}`,
    file: `boards/b${i}.html`,
    width: 1000 + i,
  }));
  return {
    "manifest.json": JSON.stringify({ title: "T", boards }),
    ...Object.fromEntries(boards.map((b) => [b.file, `<html><body><a href="#board:b0">b${b.id}</a></body></html>`])),
  } as Record<string, string>;
};

const recording = () => {
  const calls: { html: string; width: number }[] = [];
  const renderer: Renderer = {
    png: async (input) => {
      calls.push(input);
      return Buffer.from(`PNG${calls.length}`);
    },
    pdf: async () => Buffer.alloc(0),
  };
  return { calls, renderer };
};

describe("renderBoardPreviews", () => {
  it("renders each listed board asked for, at the manifest's width, at most six", async () => {
    const { calls, renderer } = recording();
    const files = design(8);
    const paths = Object.keys(files).filter((p) => p.startsWith("boards/"));
    const out = await renderBoardPreviews({ renderer }, files, paths);
    expect(out.unavailable).toBeNull();
    expect(out.images).toHaveLength(MAX_PUBLISH_PREVIEWS);
    expect(out.images[0]).toEqual({ path: "boards/b0.html", png: Buffer.from("PNG1") });
    expect(calls.map((c) => c.width)).toEqual([1000, 1001, 1002, 1003, 1004, 1005]);
    // Overview frame, as the PNG export: links between boards are not kept.
    expect(calls[0].html).not.toContain("#board:b0");
  });

  it("skips a path the manifest does not list", async () => {
    const { calls, renderer } = recording();
    const out = await renderBoardPreviews({ renderer }, design(2), ["boards/b1.html", "boards/gone.html"]);
    expect(out.images.map((i) => i.path)).toEqual(["boards/b1.html"]);
    expect(calls).toHaveLength(1);
  });

  it("gives no images and export_renderer_unavailable without a renderer, or when it or the wake fails", async () => {
    const files = design(1);
    const want = { images: [], unavailable: "export_renderer_unavailable" };
    expect(await renderBoardPreviews(undefined, files, ["boards/b0.html"])).toEqual(want);
    expect(await renderBoardPreviews({ renderer: null }, files, ["boards/b0.html"])).toEqual(want);
    const failing: Renderer = { png: async () => Promise.reject(new Error("boom")), pdf: async () => Buffer.alloc(0) };
    expect(await renderBoardPreviews({ renderer: failing }, files, ["boards/b0.html"])).toEqual(want);
    const { renderer } = recording();
    const wake = async () => Promise.reject(new Error("asleep"));
    expect(await renderBoardPreviews({ renderer, wake }, files, ["boards/b0.html"])).toEqual(want);
  });
});
