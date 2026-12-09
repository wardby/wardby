/**
 * The MCP Apps (spec 2026-01-26) view for Wardby documents and the work list: one self-contained HTML page,
 * served as the `ui://` resource that get_document and list_work name in their tool `_meta.ui.resourceUri`.
 * Hand-written against the spec with no SDK. It reads card data only from a tool result's `_meta`
 * ("wardby/card", "wardby/list"); person-written text goes in via textContent, document content only ever
 * into the srcdoc of an `<iframe sandbox="">`, and it accepts messages only from its host (window.parent).
 */
export const DOCUMENT_CARD_URI = "ui://wardby/document-card.html";

export const DOCUMENT_CARD_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  /* The web app's own tokens (src/web/app/styles.css): the card reads as the app, in light and dark. */
  :root { color-scheme:light dark; --bg:#ffffff; --fg:#1b1f27; --muted:#5d6675; --line:#d6dae1; --accent:#2f6fed; --accent-text:#ffffff; --ok:#1a7f4b; --warn:#b26a00; }
  @media (prefers-color-scheme: dark) { :root { --bg:#1c2027; --fg:#e6e9ef; --muted:#9aa3b2; --line:#2f3541; --accent:#6c9bff; --accent-text:#0c1018; } }
  [hidden] { display:none !important; }
  body { margin:0; font:14px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--fg); }
  .card { padding:14px 16px; border:1px solid var(--line); border-radius:10px; display:grid; gap:8px; }
  .kind { font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); }
  h1 { font-size:16px; margin:0; }
  .meta { color:var(--muted); font-size:13px; }
  .row { display:flex; gap:8px; flex-wrap:wrap; }
  button { font:inherit; padding:6px 14px; border-radius:999px; border:1px solid transparent; background:color-mix(in srgb, var(--fg) 7%, transparent); color:var(--fg); cursor:pointer; }
  button:hover { background:color-mix(in srgb, var(--fg) 12%, transparent); }
  button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  button.primary { background:var(--accent); border-color:var(--accent); color:var(--accent-text); font-weight:600; }
  button.primary:hover { background:color-mix(in srgb, var(--accent) 88%, black); }
  #status { font-size:13px; color:var(--muted); min-height:1em; }
  .doc iframe { width:100%; height:520px; border:1px solid var(--line); border-radius:6px; display:block; background:var(--bg); }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; }
  .tabs button { background:transparent; border-radius:0; padding:4px 2px; border-bottom:2px solid transparent; color:var(--muted); }
  .tabs button[aria-pressed="true"] { color:var(--fg); border-bottom-color:var(--accent); font-weight:600; }
  .stage { overflow:hidden; border:1px solid var(--line); border-radius:6px; background:#fff; }
  .stage iframe { border:0; transform-origin:0 0; pointer-events:none; display:block; }
  #url { user-select:all; }
  .step { border:1px dashed var(--line); border-radius:8px; padding:10px; display:grid; gap:8px; }
  .step label { display:flex; gap:6px; align-items:center; }
  .ask { align-items:center; }
  .rows { display:grid; gap:10px; max-height:460px; overflow:auto; padding-right:4px; }
  .toggle { border:0; background:transparent; padding:2px 0; color:var(--muted); font-size:12px; text-align:left; }
  .wrow { border-top:1px solid var(--line); padding-top:8px; display:grid; gap:4px; }
  .wrow .t { font-weight:600; }
  .wrow .m { color:var(--muted); font-size:12px; }
  .wrow .docs { display:flex; flex-direction:column; gap:2px; }
  .wrow .docs button { text-align:left; border:0; border-radius:0; background:transparent; padding:2px 0; color:var(--fg); text-decoration:underline; text-underline-offset:2px; }
  .badge { font-size:11px; color:var(--muted); }
  .setbar { display:flex; gap:6px; flex-wrap:wrap; align-items:center; font-size:12px; }
  .setbar .name { color:var(--muted); margin-right:4px; }
  .setbar button { padding:3px 8px; font-size:12px; }
  .setbar button[aria-current="true"] { box-shadow:inset 0 0 0 1px var(--accent); font-weight:600; }
  .setbar .st { color:var(--muted); font-weight:400; }
  .reviewers { margin:0; padding:0; list-style:none; display:grid; gap:2px; font-size:13px; }
  .reviewers li { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .reviewers .me .rv-name { font-weight:600; }
  .chip { font-size:11px; border:1px solid var(--line); border-radius:999px; padding:1px 8px; color:var(--muted); }
  .chip.verdict-approved { color:var(--ok); border-color:var(--ok); }
  .chip.verdict-changes_requested { color:var(--warn); border-color:var(--warn); }
  .chip.older { color:var(--muted); border-color:var(--line); }
</style></head>
<body><div class="card" id="listView" hidden>
  <div class="kind">Wardby work</div>
  <div class="tabs" id="listTabs"></div>
  <form class="row" id="search"><input id="q" type="search" aria-label="Search work" maxlength="200" placeholder="Search titles, sets and issue keys" style="flex:1;min-width:0;font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--fg)"><button>Search</button></form>
  <div class="row ask" id="issueRow" hidden><span class="meta" id="issueText"></span><button id="showIssue" hidden>Show this issue</button></div>
  <div id="rows" class="rows"></div>
  <div id="listStatus" class="meta"></div>
</div>
<div class="card" id="docView">
  <div class="row" id="backRow" hidden><button id="back">← Back to the list</button></div>
  <div class="setbar" id="setbar" hidden></div>
  <div class="kind" id="kind">Wardby document</div>
  <h1 id="title">Loading…</h1>
  <div class="meta" id="meta"></div>
  <ul class="reviewers" id="reviewers" aria-label="Reviewers" hidden></ul>
  <div class="meta" id="final" hidden></div>
  <div class="doc" id="doc" hidden></div>
  <div class="tabs" id="tabs" hidden></div>
  <div class="stage" id="stage" hidden></div>
  <div class="row">
    <span class="row" id="actions" hidden>
      <button class="primary" id="approve">Approve</button>
      <button id="changes">Request changes</button>
    </span>
    <span class="meta" id="mine" hidden></span>
    <button id="choose" hidden>Choose this option…</button>
    <button id="submit" hidden>Submit for review</button>
    <button id="open" hidden>Open to review ↗</button>
  </div>
  <div id="chooseStep" class="step" hidden>
    <div class="meta">Approve this option, and reject:</div>
    <div id="chooseList"></div>
    <div class="row"><button class="primary" id="chooseConfirm">Approve and reject</button><button id="chooseCancel">Cancel</button></div>
  </div>
  <div class="row ask">
    <span class="meta">Ask Claude:</span>
    <button data-ask="comments">Summarise open comments</button>
    <button data-ask="changes">What changed since the last version?</button>
    <button data-ask="decide">What still needs deciding?</button>
  </div>
  <div class="meta" id="url" hidden></div>
  <div id="status"></div>
</div>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  let nextId = 1; const pending = new Map(); let card = null;
  const send = (m) => window.parent.postMessage(Object.assign({ jsonrpc: "2.0" }, m), "*");
  const request = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ id, method, params }); });
  const notify = (method, params) => send(params === undefined ? { method } : { method, params });

  // State wording comes with the data (card-data.ts, review-state.ts stateBadge): one source for every surface.
  const badgeOf = (x) => x.stateText || x.state;
  // A short status for a tool result: the refusal code only (never the server's text or raw JSON), or okText. A
  // refusal's first text is its code alone or "<code>: <detail>" (mcp/tools mapped()); anything else is "error".
  const short = (r, okText) => {
    if (!(r && r.isError)) return okText;
    const first = ((r.content || [])[0] || {}).text || "";
    const code = first.match(/^[a-z][a-z0-9_]*(?=:|$)/);
    return "Refused: " + (code ? code[0] : "error");
  };
  const failed = (e) => "Error: " + ((e && typeof e.message === "string" && e.message) || "the request failed");
  const HTTPS = /^https:\\/\\//;
  // The stored issue-ref shapes (core/work/issue-refs.ts JIRA_KEY / GITHUB_KEY); nothing else (no spaces, no newlines).
  const ISSUE_REF = /^(?:jira:[A-Z][A-Z0-9_]{1,100}-\\d{1,20}|github:[\\w.-]{1,100}\\/[\\w.-]{1,100}#\\d{1,20})$/;
  // The Choose step's ticks by candidate id, kept across Cancel and refreshes of the same version.
  let ticks = new Map(); let ticksKey = "";

  let list = null;
  function render(result) {
    // Card data rides in the result's _meta: the view reads it, the model does not see it.
    const meta = (result && result._meta) || {};
    if (meta["wardby/list"]) { renderList(meta["wardby/list"]); return; }
    $("listView").hidden = true; $("docView").hidden = false; $("backRow").hidden = !list;
    const sc = meta["wardby/card"];
    if (!sc) { $("title").textContent = "No card data"; return; }
    card = sc;
    const key = sc.documentId + "@" + sc.versionNumber;
    if (key !== ticksKey) { ticks = new Map(); ticksKey = key; }
    $("kind").textContent = sc.kind === "design" ? "Wardby design" : "Wardby document";
    $("title").textContent = sc.title;
    const p = sc.progress || { approved: 0, total: 0 };
    // Progress shown and worded as the page's banner (review-model.ts bannerText, review-state.ts reviewersApprovedText): none for a draft, rejected,
    // finished, replaced or archived document, or one without reviewers.
    const noProgress = ["draft", "rejected", "finished", "replaced", "archived"].includes(sc.state) || !p.total;
    $("meta").textContent = "Version " + sc.versionNumber + " · " + badgeOf(sc) +
      (noProgress ? "" : " · " + (sc.progressText || (p.approved + " of " + p.total + (p.total === 1 ? " reviewer" : " reviewers") + " approved")));
    $("actions").hidden = !(sc.canReview && !sc.myVerdict);
    $("mine").hidden = !sc.myVerdict;
    $("mine").textContent = sc.myVerdict === "approved" ? "You approved v" + sc.currentVersion
      : sc.myVerdict === "changes_requested" ? "You requested changes on v" + sc.currentVersion : "";
    // Open only an https link; any other (a local server, say) is shown as text to copy.
    const https = HTTPS.test(sc.pageUrl || "");
    $("open").hidden = !https;
    // "Open to review" only for a current reviewer (#721 E2); anyone else just opens the page.
    $("open").textContent = sc.canReview ? "Open to review ↗" : "Open ↗";
    renderReviewers(sc.reviewers || [], sc.finalApprover);
    // The page's rule (review-ui.ts): a draft offers submitting; in review the owner may Edit reviewers.
    $("submit").hidden = !sc.canSubmit;
    $("submit").textContent = sc.state === "draft" ? "Submit for review" : "Edit reviewers";
    renderSet(sc.set);
    $("choose").hidden = !sc.choose; $("chooseStep").hidden = true;
    $("url").textContent = sc.pageUrl ? "Link: " + sc.pageUrl : "";
    $("url").hidden = !sc.pageUrl || https;
    renderBoards(sc.boards || []);
    renderDoc(sc.bodyHtml);
  }

  // The page's Reviewers list: "<name> — <chip>", and its "Final approver: <name>" line. Names are person-written:
  // text only (textContent), and never part of a message to Claude.
  const VERDICT_CLASS = { approved: "verdict-approved", changes_requested: "verdict-changes_requested", none: "verdict-none" };
  function renderReviewers(reviewers, finalApprover) {
    $("reviewers").hidden = reviewers.length === 0;
    $("reviewers").replaceChildren(...reviewers.map((r) => {
      const li = document.createElement("li"); if (r.me) li.className = "me";
      const name = document.createElement("span"); name.className = "rv-name"; name.textContent = r.name;
      // The page's chip: its colour from a fixed list only, never from a data string.
      const chip = document.createElement("span");
      chip.className = "chip " + (VERDICT_CLASS[r.verdict] || "verdict-none") + (r.older ? " older" : "");
      chip.textContent = r.chip;
      li.append(name, chip); return li;
    }));
    $("final").hidden = !finalApprover;
    $("final").textContent = finalApprover ? "Final approver: " + finalApprover : "";
  }

  // Markdown body: server-sanitised HTML, still only ever in a sandboxed frame's srcdoc (scrolls inside).
  const DOC_CSS = "<style>:root{color-scheme:light dark}body{margin:0;padding:12px 16px;font:14px/1.55 system-ui,sans-serif}" +
    "h1,h2,h3{line-height:1.25}pre{white-space:pre-wrap;padding:8px;border-radius:4px;background:rgba(127,127,127,.12)}" +
    "table{border-collapse:collapse}th,td{border:1px solid rgba(127,127,127,.4);padding:4px 8px}" +
    "blockquote{margin:0;padding-left:12px;border-left:3px solid rgba(127,127,127,.4)}</style>";
  function renderDoc(html) {
    $("doc").hidden = !html; if (!html) return;
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", ""); f.title = "Document text";
    f.srcdoc = "<!doctype html><meta charset=utf-8>" + DOC_CSS + html;
    $("doc").replaceChildren(f);
  }

  // Boards: each in a frame with an empty sandbox (no script, no same-origin); HTML only ever goes to srcdoc.
  const FRAME_H = 900; let boards = []; let current = 0;
  function renderBoards(list) {
    boards = list; $("tabs").hidden = boards.length < 2; $("stage").hidden = boards.length === 0;
    $("tabs").replaceChildren(...boards.map((b, i) => {
      const t = document.createElement("button"); t.textContent = b.name;
      t.onclick = () => { current = i; show(); }; return t;
    }));
    if (current >= boards.length) current = 0;
    show();
  }
  function show() {
    const b = boards[current]; if (!b) return;
    [...$("tabs").children].forEach((t, i) => t.setAttribute("aria-pressed", String(i === current)));
    // The content box, not clientWidth: the card's padding is inside clientWidth, and a scale from it
    // pushes the stage past the card's right edge.
    const box = $("stage").parentElement; const cs = getComputedStyle(box);
    const avail = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    const scale = Math.min(1, avail / b.width);
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", ""); f.setAttribute("tabindex", "-1"); f.title = b.name;
    f.srcdoc = b.html; f.style.width = b.width + "px"; f.style.height = FRAME_H + "px";
    f.style.transform = "scale(" + scale + ")";
    $("stage").style.width = Math.round(b.width * scale) + "px";
    $("stage").style.height = Math.round(FRAME_H * scale) + "px";
    $("stage").replaceChildren(f);
  }
  window.addEventListener("resize", show);

  async function approve() {
    if (!card) return;
    $("status").textContent = "Sending…";
    try {
      const r = await request("tools/call", { name: "review_document", arguments: { documentId: card.documentId, verdict: "approve", versionNumber: card.versionNumber } });
      $("status").textContent = short(r, "You approved v" + card.versionNumber);
      const fresh = await request("tools/call", { name: "get_document", arguments: { documentId: card.documentId } });
      if (!fresh.isError) render(fresh);
    } catch (e) { $("status").textContent = failed(e); }
  }
  $("open").onclick = async () => {
    if (!card || !HTTPS.test(card.pageUrl || "")) return;
    try {
      const r = await request("ui/open-link", { url: card.pageUrl });
      $("status").textContent = r && r.isError ? "The link did not open" : "";
    } catch (e) { $("status").textContent = "The link did not open"; }
    // The link stays on show to copy, in case the host did not open it.
    $("url").hidden = false;
  };
  // The work list (list_work): tabs, search, rows; a document link opens its card here, Back returns.
  const TABS = [["waiting", "Waiting for me"], ["active", "Active"], ["approved", "Done"]];
  function renderList(l) {
    list = l; $("docView").hidden = true; $("listView").hidden = false; $("q").value = l.q || "";
    $("listTabs").replaceChildren(...TABS.map(([k, name]) => {
      const b = document.createElement("button"); b.textContent = name + " " + (l.counts[k] ?? "");
      b.setAttribute("aria-pressed", String(k === l.tab)); b.onclick = () => loadList(k, $("q").value.trim()); return b;
    }));
    const rowsOf = (rows) => rows.map((r) => {
      const d = document.createElement("div"); d.className = "wrow";
      const t = document.createElement("div"); t.className = "t"; t.textContent = r.title;
      const m = document.createElement("div"); m.className = "m";
      m.textContent = [r.state, r.waitingOn, r.issue, r.agent].filter(Boolean).join(" · ");
      const docs = document.createElement("div"); docs.className = "docs";
      const many = r.documents.length > 1;
      const tog = document.createElement("button"); tog.className = "toggle"; tog.type = "button";
      const needs = r.documents.filter((x) => x.canApprove || x.canChoose).length;
      const label = (open) => r.documents.length + " documents" + (needs ? " (" + needs + " for you)" : "") + (open ? " ▾" : " ▸");
      tog.textContent = label(false); docs.hidden = many;
      tog.onclick = () => { docs.hidden = !docs.hidden; tog.textContent = label(!docs.hidden); };
      for (const doc of r.documents) {
        const b = document.createElement("button");
        b.textContent = (doc.option ? doc.option + " — " : "") + doc.title;
        const badge = document.createElement("span"); badge.className = "badge";
        badge.textContent = "  " + badgeOf(doc) + (doc.canApprove ? " · needs your approval" : doc.canChoose ? " · choose" : "");
        b.append(badge); b.onclick = () => openDoc(doc.id); docs.append(b);
      }
      if (many) d.append(t, m, tog, docs); else d.append(t, m, docs);
      return d;
    });
    let quiet = [];
    if (l.quiet && l.quiet.length) {
      const box = document.createElement("div"); box.className = "rows-quiet"; box.hidden = true; box.append(...rowsOf(l.quiet));
      const q = document.createElement("button"); q.className = "toggle"; q.type = "button";
      q.textContent = "Gone quiet (" + l.quiet.length + ") ▸";
      q.onclick = () => { box.hidden = !box.hidden; q.textContent = "Gone quiet (" + l.quiet.length + ")" + (box.hidden ? " ▸" : " ▾"); };
      quiet = [q, box];
    }
    $("rows").replaceChildren(...rowsOf(l.rows), ...quiet);
    // An issue-key search: the matched ref, and (only for a well-formed ref) a fixed question naming it.
    $("issueRow").hidden = !l.issue;
    $("issueText").textContent = l.issue ? "Matched issue " + l.issue : "";
    $("showIssue").hidden = !(l.issue && ISSUE_REF.test(l.issue));
    $("listStatus").textContent = l.rows.length || l.issue ? "" : "Nothing here.";
  }
  $("showIssue").onclick = async () => {
    const ref = list && list.issue;
    if (!ref || !ISSUE_REF.test(ref)) return;
    try {
      const r = await request("ui/message", { role: "user", content: [{ type: "text", text: "Show the Wardby project for issue " + ref + " (get_project)." }] });
      $("listStatus").textContent = r && r.isError ? "Claude did not take the question" : "Asked Claude";
    } catch (e) { $("listStatus").textContent = "Claude did not take the question"; }
  };
  async function loadList(tab, q) {
    $("listStatus").textContent = "Loading…";
    try {
      const r = await request("tools/call", { name: "list_work", arguments: Object.assign({ tab }, q ? { q } : {}) });
      if (r.isError) { $("listStatus").textContent = short(r, ""); return; }
      // The list card (an issue-key match included) rides in _meta; renderList shows the match.
      if (!(r._meta && r._meta["wardby/list"])) { $("listStatus").textContent = "No list in the reply."; return; }
      render(r);
    } catch (e) { $("listStatus").textContent = failed(e); }
  }
  $("search").onsubmit = (e) => { e.preventDefault(); loadList(list ? list.tab : "waiting", $("q").value.trim()); };
  // As the work page (work-index.ts): emptying the box while a search is applied (its ✕, Escape, or deleting the
  // text) drops the search at once; typing text still waits for Search or Enter.
  const cleared = () => { if ($("q").value.trim() === "" && list && list.q) loadList(list.tab, ""); };
  $("q").addEventListener("input", cleared);
  $("q").addEventListener("search", cleared);
  $("q").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || $("q").value === "") return;
    e.preventDefault(); $("q").value = ""; cleared();
  });
  $("back").onclick = () => list && loadList(list.tab, list.q);

  // The set bar: every readable option of the set; clicking one loads it into this card.
  function renderSet(set) {
    $("setbar").hidden = !set; if (!set) return;
    const name = document.createElement("span"); name.className = "name"; name.textContent = set.name || "Options";
    $("setbar").replaceChildren(name, ...set.members.map((m) => {
      const b = document.createElement("button"); b.title = m.title;
      b.setAttribute("aria-current", String(m.current));
      const st = document.createElement("span"); st.className = "st"; st.textContent = " · " + badgeOf(m);
      b.append(m.label, st);
      b.onclick = () => openDoc(m.id);
      return b;
    }));
  }
  async function openDoc(id) {
    $("status").textContent = "Loading…";
    try {
      const r = await request("tools/call", { name: "get_document", arguments: { documentId: id } });
      if (r.isError) { $("status").textContent = short(r, ""); return; }
      current = 0; render(r); $("status").textContent = "";
    } catch (e) { $("status").textContent = failed(e); }
  }

  // Choose: the candidates and their first ticks come from the server (the document page's chooseCandidates rule).
  $("choose").onclick = () => {
    if (!card || !card.choose) return;
    $("chooseList").replaceChildren(...card.choose.candidates.map((c) => {
      const l = document.createElement("label"); const b = document.createElement("input");
      b.type = "checkbox"; b.checked = ticks.has(c.id) ? ticks.get(c.id) : c.ticked; b.value = c.id;
      b.onchange = () => { ticks.set(c.id, b.checked); countTicks(); };
      const t = document.createElement("span"); t.textContent = c.label + " — " + c.title;
      l.append(b, t); return l;
    }));
    countTicks(); $("chooseStep").hidden = false;
  };
  function ticked() { return [...$("chooseList").querySelectorAll("input:checked")].map((b) => b.value); }
  function countTicks() { const n = ticked().length; $("chooseConfirm").textContent = "Approve and reject " + n; $("chooseConfirm").disabled = n === 0; }
  $("chooseCancel").onclick = () => { $("chooseStep").hidden = true; };
  $("chooseConfirm").onclick = async () => {
    $("status").textContent = "Choosing…";
    try {
      const reject = ticked();
      const me = card.set && card.set.members.find((m) => m.current);
      const r = await request("tools/call", { name: "choose_plan_option", arguments: { documentId: card.documentId, versionNumber: card.versionNumber, reject } });
      $("status").textContent = short(r, "Chose " + (me ? me.label : card.title) + "; rejected " + reject.length);
      const fresh = await request("tools/call", { name: "get_document", arguments: { documentId: card.documentId } });
      if (!fresh.isError) render(fresh);
    } catch (e) { $("status").textContent = failed(e); }
  };

  // Ask Claude: a fixed question naming only the document id (never its title or any text a person wrote,
  // so nothing inside a document can speak as the user).
  const ASK = {
    comments: "Summarise the open comment threads on Wardby document {id}: who raised what, and what is still unanswered.",
    changes: "What changed in Wardby document {id} between its latest version and the one before? Use the version list and read both.",
    decide: "Looking at Wardby document {id} and its review state, what still needs deciding, and by whom?",
  };
  for (const b of document.querySelectorAll("[data-ask]")) b.onclick = async () => {
    if (!card) return;
    try {
      const r = await request("ui/message", { role: "user", content: [{ type: "text", text: ASK[b.dataset.ask].replace("{id}", card.documentId) }] });
      $("status").textContent = r && r.isError ? "Claude did not take the question" : "Asked Claude";
    } catch (e) {}
  };
  $("approve").onclick = () => approve();
  // Request changes goes through Claude: a verdict without a note tells the owner nothing, so Claude asks what
  // should change and records the verdict with that note. The text names only the id and version (fixed wording).
  const CHANGES = "I want to request changes on Wardby document {id}, version {v}. Ask me what should change, then record my verdict with review_document (request_changes on versionNumber {v}) with my answer as the note.";
  $("changes").onclick = async () => {
    if (!card) return;
    try {
      const text = CHANGES.replace("{id}", card.documentId).split("{v}").join(String(card.versionNumber));
      const r = await request("ui/message", { role: "user", content: [{ type: "text", text }] });
      $("status").textContent = r && r.isError ? "Claude did not take the question" : "Asked Claude";
    } catch (e) { $("status").textContent = failed(e); }
  };

  // Submit for review / Edit reviewers go through Claude, as Request changes does: Claude lists the candidates
  // get_document gives the owner and lets the person pick. The text names only the document id (fixed wording).
  const SUBMIT = {
    submit: "Submit Wardby document {id} for review. Ask me who should review it: list the review candidates from get_document and let me pick, then call submit_for_review.",
    edit: "Change the reviewers of Wardby document {id}. Show me its current reviewers and the review candidates from get_document and let me pick, then call submit_for_review with the new list.",
  };
  $("submit").onclick = async () => {
    if (!card || !card.canSubmit) return;
    try {
      const text = SUBMIT[card.state === "draft" ? "submit" : "edit"].replace("{id}", card.documentId);
      const r = await request("ui/message", { role: "user", content: [{ type: "text", text }] });
      $("status").textContent = r && r.isError ? "Claude did not take the question" : "Asked Claude";
    } catch (e) { $("status").textContent = failed(e); }
  };

  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const m = e.data; if (!m || m.jsonrpc !== "2.0") return;
    // A host request (ping, ui/resource-teardown, ...): acknowledge it with an empty result.
    if (m.method && m.id !== undefined && m.id !== null) { send({ id: m.id, result: {} }); return; }
    if (m.id !== undefined && pending.has(m.id) && !m.method) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(m.error) : p.res(m.result); return;
    }
    if (m.method === "ui/notifications/tool-result") render(m.params);
  });

  new ResizeObserver(() => notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })).observe(document.body);

  request("ui/initialize", { appInfo: { name: "wardby-document-card", version: "0.0.1" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then(() => notify("ui/notifications/initialized"))
    .catch(() => {});
})();
</script></body></html>`;
