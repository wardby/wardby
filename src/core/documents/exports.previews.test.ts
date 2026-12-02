import { describe, expect, it } from "vitest";
import type { PrismaClient } from "#prisma";
import { RateLimitError, type RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import {
  EXPORT_RATE_BUCKET,
  EXPORTS_PER_DOCUMENT_HOUR,
  MAX_PUBLISH_PREVIEWS,
  renderBoardPreviews,
  type Renderer,
} from "./exports.js";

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

/** A limiter that allows `room` charges, recording each. */
const limiter = (room = Infinity) => {
  const charged: [string, string, number][] = [];
  const rateLimiter: RateLimiter = {
    check: async (bucket, identity, limit) => {
      if (charged.length >= room) throw new RateLimitError("rate_limited");
      charged.push([bucket, identity, limit]);
    },
  };
  return { charged, rateLimiter };
};
const db = {} as PrismaClient;
const deps = (renderer: Renderer | null, extra: object = {}) => ({
  db,
  renderer,
  rateLimiter: limiter().rateLimiter,
  ...extra,
});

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
    const lim = limiter();
    const files = design(8);
    const paths = Object.keys(files).filter((p) => p.startsWith("boards/"));
    const out = await renderBoardPreviews(deps(renderer, { rateLimiter: lim.rateLimiter }), "doc-1", files, paths);
    expect(out.unavailable).toBeNull();
    expect(out.images).toHaveLength(MAX_PUBLISH_PREVIEWS);
    expect(out.images[0]).toEqual({ path: "boards/b0.html", png: Buffer.from("PNG1") });
    expect(calls.map((c) => c.width)).toEqual([1000, 1001, 1002, 1003, 1004, 1005]);
    // Overview frame, as the PNG export: links between boards are not kept.
    expect(calls[0].html).not.toContain("#board:b0");
    // One export charge per board rendered, in the export bucket.
    expect(lim.charged).toEqual(
      Array.from({ length: 6 }, () => [EXPORT_RATE_BUCKET, "doc-1", EXPORTS_PER_DOCUMENT_HOUR]),
    );
  });

  it("renders nothing and says export_rate_limited when the export bucket is full", async () => {
    const { calls, renderer } = recording();
    const out = await renderBoardPreviews(deps(renderer, { rateLimiter: limiter(0).rateLimiter }), "doc-1", design(2), [
      "boards/b0.html",
      "boards/b1.html",
    ]);
    expect(out).toEqual({ images: [], unavailable: "export_rate_limited" });
    expect(calls).toHaveLength(0);
  });

  it("aborts the outstanding render when the wait times out", async () => {
    let aborted = false;
    let started = 0;
    const slow: Renderer = {
      png: (input) => {
        started += 1;
        return new Promise((_, reject) => {
          input.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("export_renderer_unavailable"));
          });
        });
      },
      pdf: async () => Buffer.alloc(0),
    };
    const out = await renderBoardPreviews(deps(slow), "doc-1", design(3), ["boards/b0.html", "boards/b1.html"], {
      waitMs: 20,
    });
    expect(out).toEqual({ images: [], unavailable: "export_renderer_unavailable" });
    expect(aborted).toBe(true);
    // Nothing more starts after the answer.
    await new Promise((r) => setTimeout(r, 30));
    expect(started).toBe(1);
  });

  it("skips a path the manifest does not list", async () => {
    const { calls, renderer } = recording();
    const out = await renderBoardPreviews(deps(renderer), "doc-1", design(2), ["boards/b1.html", "boards/gone.html"]);
    expect(out.images.map((i) => i.path)).toEqual(["boards/b1.html"]);
    expect(calls).toHaveLength(1);
  });

  it("gives no images and export_renderer_unavailable without a renderer, or when it or the wake fails", async () => {
    const files = design(1);
    const want = { images: [], unavailable: "export_renderer_unavailable" };
    expect(await renderBoardPreviews(undefined, "doc-1", files, ["boards/b0.html"])).toEqual(want);
    expect(await renderBoardPreviews(deps(null), "doc-1", files, ["boards/b0.html"])).toEqual(want);
    const failing: Renderer = { png: async () => Promise.reject(new Error("boom")), pdf: async () => Buffer.alloc(0) };
    expect(await renderBoardPreviews(deps(failing), "doc-1", files, ["boards/b0.html"])).toEqual(want);
    const { renderer } = recording();
    const wake = async () => Promise.reject(new Error("asleep"));
    expect(await renderBoardPreviews(deps(renderer, { wake }), "doc-1", files, ["boards/b0.html"])).toEqual(want);
  });
});
