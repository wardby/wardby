/**
 * Work row layout on a phone, with the app's real stylesheets (#721 step B): a long "Open the new …" pill is cut
 * inside the row instead of pushing the page sideways, and Park…/Stop… labels are no smaller than the notes under them.
 */
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const css = ["styles.css", "work.css"].map((f) => readFileSync(new URL(`./app/${f}`, import.meta.url), "utf8")).join("\n");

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
    await page.setContent(`<!doctype html><style>${css}</style><main class="main">${ROW}</main>`);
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

  it("Park… reads no smaller than its note", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`<!doctype html><style>${css}</style><main class="main">${ROW}</main>`);
    const size = (sel: string) =>
      page.locator(sel).evaluate((el) => parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el).fontSize));
    expect(await size(".w-park")).toBeGreaterThanOrEqual(await size(".w-control-note"));
    await page.close();
  }, 60_000);
});
