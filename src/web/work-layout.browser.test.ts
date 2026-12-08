/**
 * Work row layout on a phone, with the app's real stylesheets (#721 step B): a long "Open the new …" pill is cut
 * inside the row instead of pushing the page sideways, and Park…/Stop… labels are no smaller than the notes under them.
 */
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const css = ["styles.css", "work.css"]
  .map((f) => readFileSync(new URL(`./app/${f}`, import.meta.url), "utf8"))
  .join("\n");

const ROW = `<div class="work-panel"><ul class="w-rows"><li class="w-row"><div class="w-line">
  <span class="w-title">Directions</span>
  <div class="w-actions">
    <a class="pill neutral w-rebuilt" href="#" title="t"><span class="w-pill-text">Open the new Critique: round14-saved-card-reminders-directions-and-more</span></a>
    <span class="w-work-control"><button class="w-icon-btn w-labeled-btn w-park">Park…</button><span class="w-control-note muted">Pause it; Unpark resumes.</span></span>
    <button class="w-more" aria-label="More">⋯</button>
  </div>
</div></li></ul></div>`;

describe.skipIf(!existsSync(chromium.executablePath()))("work row layout (browser)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("at 390 a long rebuilt pill is cut in the row and the page does not scroll sideways", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main">${ROW}</main></div>`,
    );
    const sideways = await page
      .locator("html")
      .evaluate((root) => root.scrollWidth - root.ownerDocument.defaultView!.innerWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    const more = await page.locator(".w-more").boundingBox();
    expect(more!.x + more!.width).toBeLessThanOrEqual(390);
    await page.close();
  }, 60_000);

  it("a Recently opened item is as wide as its chip, so the gaps between chips are even", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const long = "Direction A: Weekend Slots and the rest of a very long document title that is cut";
    await page.setContent(
      `<!doctype html><style>${css}</style><main class="main"><section class="recent"><ul>` +
        `<li><a class="recent-item" href="#"><span class="recent-title">${long}</span></a></li>` +
        `<li><a class="recent-item" href="#"><span class="recent-title">Short</span></a></li></ul></section></main>`,
    );
    const li = await page.locator(".recent li").first().boundingBox();
    const chip = await page.locator(".recent-item").first().boundingBox();
    expect(Math.abs(li!.width - chip!.width)).toBeLessThan(1);
    await page.close();
  }, 60_000);

  it("dialog buttons are the 34px dialog size (DESIGN)", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><dialog open class="dlg"><div class="dlg-actions">` +
        `<button class="pill neutral">Cancel</button><button class="pill primary">Park</button></div></dialog>`,
    );
    for (const b of await page.locator(".dlg-actions button").all())
      expect(Math.round((await b.boundingBox())!.height)).toBe(34);
    await page.close();
  }, 60_000);

  it("the No longer needed fold looks like the other folds: sentence case, same size (#721 step C)", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><main class="main"><div class="work-panel">` +
        `<div class="fold"><button class="fold-toggle" id="a">Done projects <span class="count">3</span></button></div>` +
        `<section class="w-closed"><button class="fold-toggle" id="b">No longer needed <span class="count">2</span></button>` +
        `<span class="w-quiet-note muted">Reviews whose work was stopped.</span></section></div></main>`,
    );
    const style = (sel: string) =>
      page.locator(sel).evaluate((el) => {
        const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
        return { size: cs.fontSize, transform: cs.textTransform };
      });
    expect(await style("#b")).toEqual(await style("#a"));
    expect(
      await page.locator(".w-quiet-note").evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).fontSize),
    ).toBe("11.48px");
    await page.close();
  }, 60_000);

  it("shrunk to its floor, the top bar's status still shows its whole state (#721 step C)", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><header class="topbar">` +
        `<nav class="crumbs"><a class="crumb" href="#">Work</a><span class="title">Brief: saved card reminders</span></nav>` +
        `<a class="next-stage based-on" href="#">Next: Critique: saved card reminders critique</a>` +
        `<div class="review-banner state-finished" style="--status-ch:10; flex: 0 0 0px"><button class="rb-status"><span class="rb-text">` +
        `<span class="rb-part">Handed off</span><span class="rb-part"> · Critique built again</span></span>` +
        `<span class="rb-more">›</span></button></div>` +
        `<div class="group page-actions"><button>Wide view</button><button>Share</button><button>Comment</button>` +
        `<button>Help</button></div><span class="save">Saved</span><div class="account"><button>D</button></div></header>`,
    );
    // The state (the first part) is never cut short with an ellipsis.
    const cut = await page
      .locator(".rb-part")
      .first()
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(cut).toBeLessThanOrEqual(0);
    await page.close();
  }, 60_000);

  it("Park… reads no smaller than its note", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main">${ROW}</main></div>`,
    );
    const size = (sel: string) =>
      page.locator(sel).evaluate((el) => parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el).fontSize));
    expect(await size(".w-park")).toBeGreaterThanOrEqual(await size(".w-control-note"));
    await page.close();
  }, 60_000);
  it("Park… and Stop… sit in the same place on every Active row, whatever else the row has (#721 R16 P1)", async () => {
    const control = (c: "park" | "stop", label: string, note: string) =>
      `<span class="w-work-control w-work-control-${c}"><button class="w-icon-btn w-labeled-btn w-${c}">` +
      `<span class="w-btn-label">${label}</span></button><span class="w-control-note muted">${note}</span></span>`;
    const parkStop =
      control("park", "Park…", "Pauses it; Unpark resumes it.") +
      control("stop", "Stop…", "Ends it here; Reopen brings it back.");
    const more = `<span class="w-overflow"><button class="icon-only w-icon-btn w-more">⋯</button></span>`;
    const row = (meta: string, before: string, after = more) =>
      `<li class="w-row"><div class="w-line"><span class="w-meta muted">${meta}</span>` +
      `<div class="w-actions">${before}${parkStop}${after}</div></div></li>`;
    for (const width of [1280, 900]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main"><div class="work-panel"><ul class="w-rows">` +
          row("Waiting on Priya Reviewer · 2m", "") +
          row(
            "With frank-writer · changes requested by Priya Reviewer and Frankie Reviewer · 3 h",
            `<button class="pill w-mark-done">Mark done</button>`,
          ) +
          row("1 in review · 1d", `<a class="pill primary" href="#">Choose…</a>`) +
          // A row with no "⋯" keeps its place too.
          row(
            "Waiting on Priya Reviewer · 2m",
            "",
            `<span class="w-overflow w-overflow-none" aria-hidden="true"></span>`,
          ) +
          `</ul></div></main></div>`,
      );
      for (const sel of [".w-park", ".w-stop"]) {
        const xs = await page
          .locator(sel)
          .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
        expect(new Set(xs).size, `${sel} at ${width}: ${xs.join(", ")}`).toBe(1);
      }
      await page.close();
    }
  }, 60_000);
  it("an Active row keeps one shape whatever its meta line's length: the meta line beside Park… and Stop… (#721 D-R16-12)", async () => {
    const control = (c: "park" | "stop", label: string, note: string) =>
      `<span class="w-work-control w-work-control-${c}"><button class="w-icon-btn w-labeled-btn w-${c}">` +
      `<span class="w-btn-label">${label}</span></button><span class="w-control-note muted">${note}</span></span>`;
    const row = (meta: string) =>
      `<li class="w-row"><div class="w-line"><span class="w-meta muted">${meta}</span><div class="w-actions">` +
      control("park", "Park…", "Pauses it; Unpark resumes it.") +
      control("stop", "Stop…", "Ends it here; Reopen brings it back.") +
      `<span class="w-overflow"><button class="icon-only w-icon-btn w-more">⋯</button></span></div></div></li>`;
    for (const width of [1440, 1280, 1000]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main"><div class="work-panel"><ul class="w-rows">` +
          row("Waiting on Priya Reviewer · 2m") +
          row(
            "With frank-writer · changes requested by Priya Reviewer, Frankie Reviewer, Lee Reviewer and " +
              "Charli Reviewer on the second version of the directions · 3 h",
          ) +
          `</ul></div></main></div>`,
      );
      const offsets = await page.locator(".w-row").evaluateAll((rows) =>
        rows.map((r) => {
          const top = r.getBoundingClientRect().y;
          const y = (sel: string) => Math.round(r.querySelector(sel)!.getBoundingClientRect().y - top);
          return { meta: y(".w-meta"), park: y(".w-park") };
        }),
      );
      expect(offsets[1], `at ${width}`).toEqual(offsets[0]);
      await page.close();
    }
  }, 60_000);
  it("the top bar never cuts the stage crumb, and Next wraps in the status row under it (#721 R16 3.5)", async () => {
    const stage = "Critique of gift wrap directions";
    const next = "Moved on to Proposal: email alerts for saved searches and the rest of a long stage title";
    for (const width of [1280, 1000, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="app"><header class="topbar">` +
          `<div class="crumbs"><a class="crumb muted crumb-root" href="#">Work</a><span class="crumb-sep">/</span>` +
          `<a class="crumb muted crumb-mid" href="#">saved searches (smart alerts) for every customer segment</a>` +
          `<span class="crumb-sep">/</span><a class="crumb muted crumb-stage" href="#">${stage}</a>` +
          `<span class="crumb-sep">/</span><b class="title">Critique: gift wrap directions, the long one</b>` +
          `<span class="badge">v1</span></div>` +
          `<div class="review-banner state-in_review" style="--status-ch:9"><button class="rb-status"><span class="rb-text">` +
          `<span class="rb-part">In review</span></span></button></div>` +
          `<div class="group page-actions"><button>Wide view</button><button>Share</button><button>Comment</button></div>` +
          `<span class="save">Saved</span></header>` +
          `<div class="status-row"><div class="working-bar-host"></div>` +
          `<span class="next-stage based-on"><a href="#">${next}</a></span><span class="based-on" hidden></span></div>` +
          `</div>`,
      );
      // The stage crumb is whole above phone width (at phone width it is one line, cut with an ellipsis if it must:
      // D-R16-5, the next test).
      if (width > 639) {
        const stageCut = await page
          .locator(".crumb-stage")
          .evaluate(
            (el) =>
              el.scrollWidth > el.clientWidth + 1 ||
              el.ownerDocument.defaultView!.getComputedStyle(el).textOverflow === "ellipsis",
          );
        expect(stageCut, `stage crumb at ${width}`).toBe(false);
      }
      // Next is whole too: under the top bar, wrapping.
      const nextEl = page.locator(".status-row .next-stage");
      expect(await nextEl.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `next at ${width}`).toBe(true);
      expect(await nextEl.textContent()).toBe(next);
      const bar = (await page.locator(".topbar").boundingBox())!;
      const row = (await page.locator(".status-row").boundingBox())!;
      expect(row.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
      const sideways = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.ownerDocument.defaultView!.innerWidth);
      expect(sideways, `sideways at ${width}`).toBeLessThanOrEqual(0);
      await page.close();
    }
  }, 60_000);

  it("the decision line reads like the meta line: same size, muted, same left edge (#721 D-R16-2)", async () => {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main"><div class="work-panel">` +
          `<ul class="w-rows"><li class="w-row"><div class="w-head"><span class="w-title">Critique</span></div>` +
          `<div class="w-line"><span class="w-meta muted">Waiting on Priya Reviewer · 2m</span></div>` +
          `<div class="w-decision muted">Moved on: the Critique is written.</div></li></ul></div></main></div>`,
      );
      const look = (sel: string) =>
        page.locator(sel).evaluate((el) => {
          const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          return { size: cs.fontSize, x: Math.round(range.getBoundingClientRect().x) };
        });
      expect(await look(".w-decision"), `at ${width}`).toEqual(await look(".w-meta"));
      await page.close();
    }
  }, 60_000);

  it("on a phone the stage crumb never breaks mid-word: one line, the title cut first (#721 D-R16-5)", async () => {
    for (const stage of ["Critique", "Critique of gift wrap directions"]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="app"><header class="topbar">` +
          `<div class="crumbs"><a class="crumb muted crumb-root" href="#">Work</a>` +
          `<button type="button" class="crumb-fold">…</button><span class="muted crumb-sep crumb-fold-sep">/</span>` +
          `<a class="crumb muted crumb-mid" href="#">pickup slots (smooth)</a><span class="crumb-sep">/</span>` +
          `<a class="crumb muted crumb-stage" href="#" title="${stage}">${stage}</a><span class="crumb-sep">/</span>` +
          `<b class="title">Critique: Directions overview (pickup slots)</b><span class="badge">v1</span></div>` +
          `<div class="review-banner state-in_review" style="--status-ch:9"><button class="rb-status"><span class="rb-text">` +
          `<span class="rb-part">In review · 1 of 3 verdicts in</span></span></button></div>` +
          `<div class="group page-actions"><button>Share</button><button>Comment</button></div></header></div>`,
      );
      const crumb = page.locator(".crumb-stage");
      const shape = await crumb.evaluate((el) => {
        const r = el.ownerDocument.createRange();
        r.selectNodeContents(el);
        const lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
        const cs = el.ownerDocument.defaultView!.getComputedStyle(el);
        return { lines, cut: el.scrollWidth > el.clientWidth, ellipsis: cs.textOverflow === "ellipsis" };
      });
      expect(shape.lines, `${stage}: one line`).toBe(1);
      const sideways = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.ownerDocument.defaultView!.innerWidth);
      expect(sideways, stage).toBeLessThanOrEqual(0);
      expect((await crumb.boundingBox())!.width, stage).toBeLessThanOrEqual(195);
      // Cut only with an ellipsis (the whole name is its tooltip).
      if (shape.cut) expect(shape.ellipsis, stage).toBe(true);
      // A one-word stage name fits whole: the title takes the cut.
      if (stage === "Critique") expect(shape.cut, stage).toBe(false);
      await page.close();
    }
  }, 60_000);

  it("with room in the top bar, no crumb and not the title is cut (#721 D-R16-6)", async () => {
    for (const [mid, stage] of [
      ["round14 saved card reminders directions", "Critique"],
      ["…directions", "…critique"],
    ]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="app"><header class="topbar">` +
          `<div class="crumbs"><a class="crumb muted crumb-root" href="#">Work</a><span class="crumb-sep">/</span>` +
          `<a class="crumb muted crumb-mid${mid.startsWith("…") ? " crumb-cut" : ""}" href="#">${mid}</a>` +
          `<span class="crumb-sep">/</span>` +
          `<a class="crumb muted crumb-stage${stage.startsWith("…") ? " crumb-cut" : ""}" href="#">${stage}</a>` +
          `<span class="crumb-sep">/</span><b class="title">Critique: round14-saved-card-reminders directions</b>` +
          `<span class="badge">v1</span></div>` +
          `<div class="review-banner state-in_review" style="--status-ch:7"><button class="rb-status"><span class="rb-text">` +
          `<span class="rb-part">Stopped</span></span></button></div>` +
          `<div class="group page-actions"><button>Wide view</button><button>Comment</button></div></header></div>`,
      );
      const cut = await page
        .locator(".crumbs .crumb, .crumbs .title")
        .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
      expect(cut, `${mid} / ${stage}`).toEqual([]);
      await page.close();
    }
  }, 60_000);

  it("the owner's actions are one button size, the everyday and the weightier ones alike (#721 D-R16-11)", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const info = `<button type="button" class="link rv-explain-toggle" aria-label="What it does">i</button>`;
    const weighty = (label: string) =>
      `<div class="rv-explained"><div class="rv-explained-row"><button type="button" class="neutral">${label}</button>` +
      `${info}</div><p class="rv-explain muted" hidden>…</p></div>`;
    await page.setContent(
      `<!doctype html><style>${css}</style><aside class="rv-panel"><div class="rv-section rv-owner"><h4>Owner actions</h4>` +
        `<div class="rv-actions rv-manage"><button type="button" class="neutral">Reject</button>${info}` +
        `<button type="button" class="neutral">Edit reviewers</button>${info}` +
        `<button type="button" class="neutral">Mark replaced by…</button>${info}</div>` +
        weighty("Force approve") +
        weighty("Archive") +
        weighty("Make this set a gate") +
        `</div></aside>`,
    );
    const heights = await page
      .locator(".rv-owner button:not(.rv-explain-toggle)")
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(heights).toHaveLength(6);
    expect(new Set(heights).size, heights.join(", ")).toBe(1);
    await page.close();
  }, 60_000);

  it("a Recently opened chip cuts the feature, never the title; on a phone the chips are one row (#721 D-R16-3)", async () => {
    const chip = (title: string) =>
      `<li><a class="recent-item" href="#"><span class="recent-title"><span class="recent-feature">pickup slots (smooth)` +
      ` and the rest of a long feature</span><span class="recent-sep"> · </span><span class="recent-name">${title}</span>` +
      `</span></a></li>`;
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main"><section class="recent"><ul>` +
          ["Directions overview", "Direction A", "Direction B", "Critique", "Brief"].map(chip).join("") +
          `</ul></section></main></div>`,
      );
      const names = await page
        .locator(".recent-name")
        .evaluateAll((els) => els.map((e) => e.scrollWidth <= e.clientWidth && e.clientWidth > 0));
      expect(names, `titles whole at ${width}`).toEqual([true, true, true, true, true]);
      const features = await page
        .locator(".recent-feature")
        .evaluateAll((els) => els.map((e) => e.ownerDocument.defaultView!.getComputedStyle(e).textOverflow));
      expect(new Set(features)).toEqual(new Set(["ellipsis"]));
      const sideways = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.ownerDocument.defaultView!.innerWidth);
      expect(sideways, `sideways at ${width}`).toBeLessThanOrEqual(0);
      if (width === 390) {
        const tops = await page
          .locator(".recent li")
          .evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size);
        expect(tops, "one row on a phone").toBe(1);
      }
      await page.close();
    }
  }, 60_000);

  it("two Recently opened chips with the same title still show their feature names (#721 D-R16-3, R15-dana-2)", async () => {
    const chip = (feature: string, title: string) =>
      `<li><a class="recent-item" href="#"><span class="recent-title"><span class="recent-feature">${feature}</span>` +
      `<span class="recent-sep"> · </span><span class="recent-name">${title}</span></span></a></li>`;
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="work-page"><main class="work-main"><section class="recent"><ul>` +
          chip("pickup slots (smooth)", "Directions overview") +
          chip("gift wrap at checkout", "Directions overview") +
          chip("saved card reminders", "Direction A: One-tap saved card banner and the rest of its title") +
          `</ul></section></main></div>`,
      );
      // Each feature keeps at least four letters' width on screen, before the title is cut.
      const shown = await page.locator(".recent-feature").evaluateAll((els) =>
        els.map((e) => {
          const em = parseFloat(e.ownerDocument.defaultView!.getComputedStyle(e).fontSize);
          return e.getBoundingClientRect().width / em;
        }),
      );
      for (const w of shown) expect(w, `feature width (em) at ${width}`).toBeGreaterThanOrEqual(3.5);
      await page.close();
    }
  }, 60_000);

  it("an empty status row takes no room", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(
      `<!doctype html><style>${css}</style><div class="app"><div class="status-row"><div class="working-bar-host"></div>` +
        `<span class="next-stage based-on" hidden></span><span class="based-on" hidden></span></div></div>`,
    );
    expect((await page.locator(".status-row").boundingBox())?.height ?? 0).toBe(0);
    await page.close();
  }, 60_000);
});
