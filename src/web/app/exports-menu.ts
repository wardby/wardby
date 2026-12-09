/**
 * Exports, for designs and documents alike: the one client for both. HTML files come straight from
 * GET /export; PNG and PDF are jobs (POST /exports, poll the status, fetch the file). Every file goes
 * to the user as a download from a blob URL; server text never reaches the page except as the fixed
 * messages in api.ts (errorMessage).
 */
import { ApiError, errorMessage, type Api, type DownloadedFile, type RenderedFormat } from "./api.js";
import { append, clear, h } from "./dom.js";

const POLL_MS = 1500;
const POLL_LIMIT_MS = 3 * 60 * 1000;

/** Hands a file to the browser as a download. */
export function saveFile(file: DownloadedFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = h("a", { attrs: { href: url, download: file.filename } });
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A PNG or PDF: requests it, polls until it is done (or fails, or takes over three minutes), returns the file. */
export async function renderedExport(
  api: Api,
  opts: { format: RenderedFormat; board?: string; versionNumber?: number },
  pollMs = POLL_MS,
  limitMs = POLL_LIMIT_MS,
): Promise<DownloadedFile> {
  const id = await api.startExport(opts);
  const deadline = Date.now() + limitMs;
  for (;;) {
    const s = await api.exportStatus(id);
    if (s.status === "done") return api.exportBytes(id);
    if (s.status === "failed")
      throw new ApiError(
        s.errorCode && /^[a-z][a-z0-9_]{0,63}$/.test(s.errorCode) ? s.errorCode : "export_failed",
        502,
      );
    if (Date.now() >= deadline) throw new ApiError("export_timeout", 0);
    await wait(pollMs);
  }
}

/** Runs `job`, showing "Rendering…" (when asked) and then nothing or the error text in `note`. */
async function withNote(note: HTMLElement, busyText: string, job: () => Promise<DownloadedFile>): Promise<void> {
  note.textContent = busyText;
  try {
    saveFile(await job());
    note.textContent = "";
  } catch (err) {
    note.textContent = errorMessage(err);
  }
}

/** One entry of an Export menu. */
export interface ExportChoice {
  label: string;
  /**
   * "file": computed on request ("Preparing…"). "rendered": a renderer job ("Rendering…"); while the
   * server has no renderer it is still listed, and choosing it shows the fixed "isn't set up" text with no request.
   */
  kind: "file" | "rendered";
  job: () => Promise<DownloadedFile>;
}

/**
 * The Export menu, one component for designs and documents. `button` opens it; `choices` are read
 * when chosen (each job reads the board and version on screen then). Status and errors go to `note`
 * (default: a line inside the menu). Keyboard: Enter, Space or ArrowDown on the button opens it on the
 * first entry (ArrowUp on the last); ArrowUp/ArrowDown/Home/End move between entries; Escape closes it
 * and returns focus to the button; Tab closes it. The menu stays open after a choice.
 */
export function exportMenu(
  button: HTMLElement,
  choices: ExportChoice[],
  opts: { canRender: boolean; note?: HTMLElement },
): void {
  const menu = h("div", { class: "exp-menu", role: "menu", hidden: true });
  const note = opts.note ?? h("div", { class: "exp-note", role: "status" });
  let busy = false;
  const run = (busyText: string, job: () => Promise<DownloadedFile>) => {
    if (busy) return;
    busy = true;
    menu.setAttribute("aria-busy", "true");
    void withNote(note, busyText, job).finally(() => {
      busy = false;
      menu.removeAttribute("aria-busy");
    });
  };
  const items = choices.map((c) =>
    h(
      "button",
      {
        type: "button",
        role: "menuitem",
        tabIndex: -1,
        onClick: () => {
          if (c.kind === "file") return run("Preparing…", c.job);
          if (!opts.canRender) {
            note.textContent = errorMessage(new ApiError("export_renderer_unavailable", 503));
            return;
          }
          run("Rendering…", c.job);
        },
      },
      c.label,
    ),
  );
  append(menu, ...items);
  if (!opts.note) menu.append(note);
  document.body.append(menu);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");

  const focusItem = (i: number) => items[(i + items.length) % items.length]?.focus();
  const hide = (returnFocus = false) => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (returnFocus) button.focus();
  };
  const show = (focusAt?: number) => {
    if (!opts.note) clear(note);
    const r = button.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.maxWidth = `${Math.max(160, width - 16)}px`;
    menu.hidden = false;
    // Under the button, right-aligned to it, but never past either edge of a narrow window (measured once shown).
    const right = Math.min(Math.round(width - r.right), width - menu.offsetWidth - 8);
    menu.style.right = `${Math.max(8, right)}px`;
    button.setAttribute("aria-expanded", "true");
    if (focusAt !== undefined) focusItem(focusAt);
  };
  button.addEventListener("click", (e) => {
    if (!menu.hidden) return hide();
    // A keyboard click (Enter or Space: detail 0) opens on the first entry; a pointer click leaves focus on the button.
    show(e.detail === 0 ? 0 : undefined);
  });
  button.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    show(e.key === "ArrowDown" ? 0 : items.length - 1);
  });
  menu.addEventListener("keydown", (e) => {
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") focusItem(at + 1);
    else if (e.key === "ArrowUp") focusItem(at < 0 ? -1 : at - 1);
    else if (e.key === "Home") focusItem(0);
    else if (e.key === "End") focusItem(-1);
    else if (e.key === "Tab") return hide();
    else return;
    e.preventDefault();
  });
  document.addEventListener("mousedown", (e) => {
    const t = e.target as Node;
    if (!menu.hidden && !menu.contains(t) && !button.contains(t)) hide();
  });
  // Escape closes the menu and nothing else: captured, and registered when the page starts, so it runs
  // before any layer opened later (an older version's view) and stops the key there.
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || menu.hidden) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      hide(true);
    },
    true,
  );
}

/**
 * The design page's Export menu on `button`. `ctx` is read when an item is chosen: the board and the
 * version shown (an older version while one is being viewed). `canRender` false (no renderer on this server) keeps the PNG and PDF
 * entries but answers them with the fixed "isn't set up" text, with no request.
 */
export function exportsMenu(
  button: HTMLElement,
  api: Api,
  ctx: () => { board: string; version: number },
  canRender: boolean,
): void {
  exportMenu(
    button,
    [
      {
        label: "This board (HTML)",
        kind: "file",
        job: () => {
          const c = ctx();
          return api.exportFile({ format: "board-html", board: c.board, version: c.version });
        },
      },
      {
        label: "Whole prototype (HTML)",
        kind: "file",
        job: () => api.exportFile({ format: "prototype", version: ctx().version }),
      },
      {
        label: "This board (PNG)",
        kind: "rendered",
        job: () => {
          const c = ctx();
          return renderedExport(api, { format: "png", board: c.board, versionNumber: c.version });
        },
      },
      {
        label: "All boards (PDF)",
        kind: "rendered",
        job: () => renderedExport(api, { format: "pdf", versionNumber: ctx().version }),
      },
    ],
    { canRender },
  );
}

/**
 * The document page's Export menu: PDF (a renderer job) and the stored Markdown (.md, frontmatter
 * included). `version` is read when chosen: the older version on screen, or undefined for the current one.
 */
export function documentExportMenu(
  button: HTMLElement,
  note: HTMLElement,
  api: Api,
  version: () => number | undefined,
  canRender: boolean,
): void {
  const at = () => {
    const v = version();
    return v === undefined ? {} : { version: v };
  };
  exportMenu(
    button,
    [
      {
        label: "PDF",
        kind: "rendered",
        job: () => {
          const v = version();
          return renderedExport(api, { format: "pdf", ...(v === undefined ? {} : { versionNumber: v }) });
        },
      },
      { label: "Markdown (.md)", kind: "file", job: () => api.exportFile({ format: "markdown", ...at() }) },
    ],
    { canRender, note },
  );
}
