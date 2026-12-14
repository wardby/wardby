/**
 * The MCP Apps (spec 2026-01-26) view for Wardby documents and the work list: one self-contained HTML page,
 * served as the `ui://` resource that get_document and list_work name in their tool `_meta.ui.resourceUri`.
 * Hand-written against the spec with no SDK. It reads card data only from a tool result's `_meta`
 * ("wardby/card", "wardby/list"); person-written text goes in via textContent, document content only ever
 * into the srcdoc of an `<iframe sandbox="">`, and it accepts messages only from its host (window.parent).
 */
import { iconSvg, type IconName } from "../../core/icons/shapes.js";

export const DOCUMENT_CARD_URI = "ui://wardby/document-card.html";

/** The buttons' icons (the web page's, core/icons/shapes.ts), by the card's button kind: fixed markup, no data. */
const ICON_OF: Record<string, IconName> = {
  approve: "approve",
  request_changes: "changes",
  force_approve: "force",
  choose_this_option: "choose",
  start_review: "send",
  edit_reviewers: "reviewers",
  review: "reviewers",
  choose: "choose",
};
const ICONS = JSON.stringify(Object.fromEntries(Object.entries(ICON_OF).map(([k, name]) => [k, iconSvg(name)])));

export const DOCUMENT_CARD_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  :root { color-scheme:light; --bg:#fff; --fg:#1f1d1a; --muted:#6b675f; --line:#e3e0d9; --hover:#f3f1ec;
    --ac:#2f5fb3; --ok:#2f6b3a; --warn:#a5561a; --vio:#6a48b0; --off:#8a857b; --bad:#b3261e; }
  :root[data-theme="dark"] { color-scheme:dark; --bg:#1f1e1c; --fg:#ece9e2; --muted:#a29d93; --line:#3a3833; --hover:#2a2926;
    --ac:#8fb0f0; --ok:#86c493; --warn:#e6a465; --vio:#b9a2f0; --off:#8f8a80; --bad:#f2938a; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme]) { color-scheme:dark; --bg:#1f1e1c; --fg:#ece9e2; --muted:#a29d93; --line:#3a3833; --hover:#2a2926;
    --ac:#8fb0f0; --ok:#86c493; --warn:#e6a465; --vio:#b9a2f0; --off:#8f8a80; --bad:#f2938a; } }
  [hidden] { display:none !important; }
  body { margin:0; font:14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--fg); }
  .card { padding:14px 16px; border:1px solid var(--line); border-radius:10px; display:grid; gap:10px; }
  .top { display:flex; gap:8px; align-items:center; font-size:12.5px; color:var(--muted); min-width:0; }
  .top #crumb { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .top #open { margin-left:auto; flex:none; border:0; padding:0; background:none; color:var(--ac); font-size:12.5px; }
  h1 { font-size:17px; line-height:1.3; margin:0; }
  .label { font-weight:600; }
  .label::before { content:""; display:inline-block; width:8px; height:8px; border-radius:50%; background:currentColor; margin-right:7px; vertical-align:1px; }
  .tone-review { color:var(--ac); } .tone-warn { color:var(--warn); } .tone-ok { color:var(--ok); }
  .tone-choose { color:var(--vio); } .tone-work { color:var(--fg); } .tone-off, .tone-plain { color:var(--muted); }
  #detail { color:var(--muted); font-size:13px; margin-top:-6px; }
  .meta { color:var(--muted); font-size:13px; }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  button { font:inherit; font-size:13px; display:inline-flex; align-items:center; gap:6px; padding:5px 11px; border-radius:7px;
    border:1px solid var(--line); background:transparent; color:var(--fg); cursor:pointer; }
  button:hover { background:var(--hover); }
  button.primary { background:var(--fg); border-color:var(--fg); color:var(--bg); }
  button:focus-visible { outline:2px solid var(--ac); outline-offset:2px; }
  .icon { width:15px; height:15px; flex:none; }
  #status { font-size:13px; color:var(--muted); min-height:1em; }
  .doc iframe { width:100%; height:420px; border:1px solid var(--line); border-radius:8px; display:block; background:var(--bg); }
  .tabs { display:flex; gap:4px; flex-wrap:wrap; border-bottom:1px solid var(--line); }
  .tabs button { border:0; border-bottom:2px solid transparent; border-radius:0; padding:6px 8px; color:var(--muted); }
  .tabs button[aria-pressed="true"] { border-bottom-color:var(--fg); color:var(--fg); font-weight:600; }
  .stage { overflow:hidden; border:1px solid var(--line); border-radius:8px; background:#fff; }
  .stage iframe { border:0; transform-origin:0 0; pointer-events:none; display:block; }
  #url { user-select:all; }
  .step { border:1px solid var(--line); border-radius:8px; padding:12px; display:grid; gap:8px; background:var(--hover); }
  .step h2 { font-size:14px; margin:0; }
  .step p { margin:0; }
  .ask { align-items:center; border-top:1px solid var(--line); padding-top:10px; }
  .ask button { font-size:12.5px; padding:3px 9px; }
  .rows { display:grid; gap:12px; max-height:520px; overflow:auto; padding-right:4px; }
  .group { display:grid; gap:8px; }
  .group h2 { font-size:12px; letter-spacing:.04em; text-transform:uppercase; color:var(--muted); margin:4px 0 0; }
  .toggle { border:0; padding:2px 0; color:var(--muted); font-size:12px; text-align:left; }
  .wrow { border:1px solid var(--line); border-radius:8px; padding:10px 12px; display:grid; gap:6px; }
  .wrow .t { font-weight:600; }
  .wrow .m { color:var(--muted); font-size:12.5px; }
  .wrow .docs { display:flex; flex-direction:column; gap:2px; }
  .wrow .docs button { text-align:left; border:0; padding:2px 0; color:var(--fg); text-decoration:underline; text-underline-offset:2px; }
  .badge { font-size:11.5px; color:var(--muted); display:inline-block; text-decoration:none; white-space:pre; }
  .setbar { display:flex; gap:6px; flex-wrap:wrap; align-items:center; font-size:12px; }
  .setbar .name { color:var(--muted); margin-right:4px; }
  .setbar button { padding:3px 8px; font-size:12px; }
  .setbar button[aria-current="true"] { border-color:var(--fg); font-weight:600; }
  .setbar .st { color:var(--muted); font-weight:400; }
  .reviewers { margin:0; padding:0; list-style:none; display:grid; gap:4px; font-size:13px; }
  .reviewers li { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .reviewers .me .rv-name { font-weight:600; }
  .chip { font-size:11.5px; border:1px solid var(--line); border-radius:999px; padding:1px 8px; color:var(--muted); }
  .chip.verdict-approved { color:var(--ok); border-color:var(--ok); }
  .chip.verdict-changes_requested { color:var(--warn); border-color:var(--warn); }
  .chip.older { color:var(--muted); border-color:var(--line); }
</style></head>
<body><div class="card" id="listView" hidden>
  <div class="top"><span>Wardby work</span></div>
  <div class="tabs" id="listTabs"></div>
  <form class="row" id="search"><input id="q" type="search" aria-label="Search work" maxlength="200" placeholder="Search titles, sets and issue keys" style="flex:1;min-width:0;font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:7px;background:transparent;color:var(--fg)"><button>Search</button></form>
  <div class="row ask" id="issueRow" hidden><span class="meta" id="issueText"></span><button id="showIssue" hidden>Show this issue</button></div>
  <div id="rows" class="rows"></div>
  <div id="listStatus" class="meta"></div>
</div>
<div class="card" id="docView">
  <div class="row" id="backRow" hidden><button id="back">← Back to the list</button></div>
  <div class="top"><span id="crumb">Wardby document</span><button id="open" hidden>Open on web ↗</button></div>
  <h1 id="title">Loading…</h1>
  <div class="label tone-plain" id="label"></div>
  <div id="detail" hidden></div>
  <span class="meta" id="mine" hidden></span>
  <div class="row" id="actions"></div>
  <div id="chooseStep" class="step" role="group" aria-labelledby="chooseTitle" hidden>
    <h2 id="chooseTitle"></h2>
    <p id="chooseText"></p>
    <div class="row"><button class="primary" id="chooseConfirm"></button><button id="chooseCancel">Cancel</button></div>
  </div>
  <ul class="reviewers" id="reviewers" aria-label="Reviewers" hidden></ul>
  <div class="meta" id="final" hidden></div>
  <div class="setbar" id="setbar" hidden></div>
  <div class="doc" id="doc" hidden></div>
  <div class="tabs" id="tabs" hidden></div>
  <div class="stage" id="stage" hidden></div>
  <div class="meta" id="url" hidden></div>
  <div id="status"></div>
  <div class="row ask" id="askRow" hidden>
    <span class="meta">Ask Claude:</span>
    <button data-ask="comments">Summarise open comments</button>
    <button data-ask="changes">What changed since the last version?</button>
    <button data-ask="decide">What still needs deciding?</button>
  </div>
</div>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  let nextId = 1; const pending = new Map(); let card = null;
  const send = (m) => window.parent.postMessage(Object.assign({ jsonrpc: "2.0" }, m), "*");
  const request = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ id, method, params }); });
  const notify = (method, params) => send(params === undefined ? { method } : { method, params });

  // The app's own icons (core/icons/shapes.ts), fixed markup by button kind; a kind not listed gets none.
  const ICONS = ${ICONS};
  const withIcon = (b, kind) => {
    if (Object.prototype.hasOwnProperty.call(ICONS, kind)) {
      const t = document.createElement("template"); t.innerHTML = ICONS[kind]; b.prepend(t.content.firstChild);
    }
    return b;
  };
  // The label's colour by its state code, from this fixed list only (never from a data string).
  const TONES = { in_review: "review", changes_asked: "warn", changes_requested: "warn", approved: "ok", chosen: "ok",
    moved_on: "ok", last_stage_done: "ok", choosing: "choose", option: "choose", being_written: "work", being_revised: "work",
    not_run: "work", waiting_on_children: "work", draft: "work", not_chosen: "off", archived: "off", content: "off",
    ended: "off", rejected: "off" };
  const tone = (code) => "tone-" + (Object.prototype.hasOwnProperty.call(TONES, code) ? TONES[code] : "plain");

  // Claude's light or dark (the host context's theme), else the computer's setting.
  let theme = "";
  function setTheme(t) {
    if (t !== "light" && t !== "dark") return;
    theme = t; document.documentElement.dataset.theme = t;
    if (card) renderDoc(card.bodyHtml);
  }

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

  let list = null;
  // What the host offers: its ui/initialize answer (null until it answers) and what it has refused since. Nothing
  // that depends on the host is drawn before it answers. Tool calls are tried whatever the answer lists (some hosts
  // run them without listing serverTools); once the host refuses one (a JSON-RPC error, or no answer in time), tool
  // controls ask Claude in fixed words instead. Links follow openLinks and stop after a refused link; messages to
  // Claude follow message.
  let caps = null;
  const refused = { tools: false, link: false };
  const can = (k) => !!(caps && caps[k]);
  const tools = () => caps !== null && !refused.tools;
  const links = () => can("openLinks") && !refused.link;
  const msg = () => can("message");
  const REFUSED = { refused: true };
  // Why tool calls fell back (the first refusal: which call, and the host's error as short text), shown with each
  // fallback so a click says what happened.
  let whyRefused = "";
  const hostError = (e) => String((e && e.message) || "no reason given").replace(/\\s+/g, " ").slice(0, 120);
  const CALL_TIMEOUT_MS = 15000;
  // A call that changes something (approve, choose) and got no answer may still have run: it is never sent again,
  // to the host or to Claude; the card says so instead.
  const MAYBE_DONE = { maybeDone: true };
  const maybeDone = (name) =>
    name + " got no answer within " + CALL_TIMEOUT_MS / 1000 + " seconds: it may have been done. Check before trying again.";
  async function callTool(name, args, changes) {
    if (!tools()) throw REFUSED;
    let timer;
    try {
      return await Promise.race([
        request("tools/call", { name, arguments: args }),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), CALL_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      refused.tools = true;
      whyRefused = name + (e && e.message === "timeout" ? " got no answer within " + CALL_TIMEOUT_MS / 1000 + " seconds" : " was refused (" + hostError(e) + ")");
      if (last) render(last);
      throw changes && e && e.message === "timeout" ? MAYBE_DONE : REFUSED;
    } finally { clearTimeout(timer); }
  }
  // A tool control the host refused: ask Claude in fixed words when it can, else say to ask in the chat.
  async function fallback(text, statusEl) {
    const why = whyRefused ? whyRefused + ". " : "";
    if (!msg()) { statusEl.textContent = why + "Claude can't do this from the card here: ask in the chat."; return; }
    await askClaude(text, statusEl);
    statusEl.textContent = why + statusEl.textContent;
  }
  let last = null;
  function render(result) {
    last = result;
    // Card data rides in the result's _meta: the view reads it, the model does not see it.
    const meta = (result && result._meta) || {};
    if (meta["wardby/list"]) { renderList(meta["wardby/list"]); return; }
    $("listView").hidden = true; $("docView").hidden = false; $("backRow").hidden = !list || !tools();
    $("askRow").hidden = !msg();
    const sc = meta["wardby/card"];
    if (!sc) { $("title").textContent = "No card data"; return; }
    card = sc;
    const head = sc.head || { label: "", detail: null, code: "", place: null };
    $("crumb").textContent = (sc.kind === "design" ? "Wardby design" : "Wardby document") + (head.place ? " · " + head.place : "");
    $("title").textContent = sc.title;
    // The state's words are the server's (the web page's head); the code only picks the colour.
    $("label").textContent = head.label;
    $("label").className = "label " + tone(head.code);
    $("detail").textContent = head.detail || ""; $("detail").hidden = !head.detail;
    $("mine").hidden = !sc.myVerdict;
    $("mine").textContent = sc.myVerdict === "approved" ? "You approved v" + sc.currentVersion
      : sc.myVerdict === "changes_requested" ? "You requested changes on v" + sc.currentVersion : "";
    renderActions(sc.actions || []);
    $("chooseStep").hidden = true;
    // Open only an https link; any other (a local server, say) is shown as text to copy.
    const https = HTTPS.test(sc.pageUrl || "");
    $("open").hidden = !(https && links());
    renderReviewers(sc.reviewers || [], sc.finalApprover);
    renderSet(sc.set);
    $("url").textContent = sc.pageUrl ? "Link: " + sc.pageUrl : "";
    $("url").hidden = !sc.pageUrl || (https && links());
    renderBoards(sc.boards || []);
    renderDoc(sc.bodyHtml);
  }

  // The server's buttons for this viewer (card-data.ts cardActions), each with the web page's label and icon.
  const RUN = {};
  // What each button needs from the host: a server tool call (or, failing that, a message to Claude) or a message.
  const NEEDS = { approve: "tool", choose_this_option: "tool", request_changes: "message", force_approve: "message", start_review: "message", edit_reviewers: "message" };
  const runnable = (kind) => NEEDS[kind] === "tool" ? tools() || msg() : msg();
  function renderActions(actions) {
    $("actions").replaceChildren(...actions.filter((a) => Object.prototype.hasOwnProperty.call(RUN, a.kind) && runnable(a.kind)).map((a, i) => {
      const b = document.createElement("button"); b.dataset.action = a.kind; b.textContent = a.label;
      if (i === 0) b.className = "primary";
      b.onclick = () => RUN[a.kind]();
      return withIcon(b, a.kind);
    }));
    $("actions").hidden = $("actions").children.length === 0;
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

  // Markdown body: server-sanitised HTML, still only ever in a sandboxed frame's srcdoc (scrolls inside), drawn in
  // Claude's light or dark when the host says which.
  const DOC_CSS = "body{margin:0;padding:12px 16px;font:14px/1.55 system-ui,sans-serif}" +
    "h1,h2,h3{line-height:1.25}pre{white-space:pre-wrap;padding:8px;border-radius:4px;background:rgba(127,127,127,.12)}" +
    "table{border-collapse:collapse}th,td{border:1px solid rgba(127,127,127,.4);padding:4px 8px}" +
    "blockquote{margin:0;padding-left:12px;border-left:3px solid rgba(127,127,127,.4)}" +
    "li.task-item{list-style:none}li.task-item>.task-box:first-child,li.task-item>p:first-child>.task-box:first-child{margin-left:-1.25em;display:inline-block;width:1.25em}" +
    ".fm{font-size:12px;opacity:.7;margin:0 0 8px}.fm-k{opacity:.8}";
  function renderDoc(html) {
    $("doc").hidden = !html; if (!html) return;
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", ""); f.title = "Document text";
    const scheme = theme === "dark" ? "dark" : theme === "light" ? "light" : "light dark";
    f.srcdoc = "<!doctype html><meta charset=utf-8><style>:root{color-scheme:" + scheme + "}" + DOC_CSS + "</style>" + html;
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
    const avail = $("stage").parentElement.clientWidth - 2;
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

  async function approveVersion(documentId, versionNumber, statusEl, after) {
    const ask = () => fallback(approveAsk(documentId, versionNumber), statusEl);
    if (!tools()) return ask();
    statusEl.textContent = "Sending…";
    let r;
    try { r = await callTool("review_document", { documentId, verdict: "approve", versionNumber }, true); }
    catch (e) {
      if (e === MAYBE_DONE) return (statusEl.textContent = maybeDone("review_document"));
      return e === REFUSED ? ask() : (statusEl.textContent = failed(e));
    }
    const said = short(r, "Approved");
    // The reload may redraw the status line, so the result is shown again once it is done.
    statusEl.textContent = said; await after(); statusEl.textContent = said;
  }
  async function refresh() {
    try {
      const fresh = await callTool("get_document", { documentId: card.documentId });
      if (!fresh.isError) render(fresh);
    } catch (e) { /* the card stays as it is */ }
  }
  $("open").onclick = async () => {
    if (!card || !HTTPS.test(card.pageUrl || "")) return;
    try {
      const r = await request("ui/open-link", { url: card.pageUrl });
      if (r && r.isError) refused.link = true;
    } catch (e) { refused.link = true; }
    // A refused link: no more Open on web; the link is shown to copy.
    if (refused.link) { $("open").hidden = true; $("status").textContent = "The link did not open: copy it below."; }
    $("url").hidden = false;
  };

  // The work list (list_work): tabs, search, rows in their groups; a row's button opens its document's card here.
  function renderList(l) {
    list = l; $("docView").hidden = true; $("listView").hidden = false; $("q").value = l.q || "";
    // Tabs and search reload the list with list_work: without tool calls they are shown as text, and no search.
    $("search").hidden = !tools();
    $("listTabs").replaceChildren(...(l.tabs || []).map((t) => {
      const b = document.createElement(tools() ? "button" : "span"); b.textContent = t.name + " " + (t.count ?? "");
      b.setAttribute("aria-pressed", String(t.key === l.tab));
      if (tools()) b.onclick = () => loadList(t.key, $("q").value.trim());
      return b;
    }));
    const rowOf = (r) => {
      const d = document.createElement("div"); d.className = "wrow";
      const t = document.createElement("div"); t.className = "t"; t.textContent = r.title;
      const m = document.createElement("div"); m.className = "m";
      m.textContent = [r.state, r.issue, r.agent].filter(Boolean).join(" · ");
      const buttons = document.createElement("div"); buttons.className = "row";
      if (r.lead && (tools() || msg())) {
        const b = withIcon(document.createElement("button"), r.lead.kind); b.className = "lead primary";
        b.append(r.lead.label); const id = r.lead.documentId; b.onclick = () => openDoc(id, $("listStatus")); buttons.append(b);
      }
      if (r.approve && (tools() || msg())) {
        const a = r.approve; const b = withIcon(document.createElement("button"), "approve"); b.className = "approve";
        b.append(a.label);
        b.onclick = () => approveVersion(a.documentId, a.versionNumber, $("listStatus"), () => loadList(l.tab, l.q || ""));
        buttons.append(b);
      }
      const docs = document.createElement("div"); docs.className = "docs";
      const many = r.documents.length > 1;
      const tog = document.createElement("button"); tog.className = "toggle"; tog.type = "button";
      const label = (open) => r.documents.length + " documents" + (open ? " ▾" : " ▸");
      tog.textContent = label(false); docs.hidden = many;
      tog.onclick = () => { docs.hidden = !docs.hidden; tog.textContent = label(!docs.hidden); };
      for (const doc of r.documents) {
        const opens = tools() || msg();
        const b = document.createElement(opens ? "button" : "span");
        b.textContent = (doc.option ? doc.option + " — " : "") + doc.title;
        const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "  " + doc.words;
        b.append(badge); if (opens) b.onclick = () => openDoc(doc.id, $("listStatus")); docs.append(b);
      }
      d.append(t, m);
      if (buttons.children.length) d.append(buttons);
      if (many) d.append(tog);
      d.append(docs);
      return d;
    };
    const groups = (l.groups || []).map((g) => {
      const box = document.createElement("section"); box.className = "group";
      const h = document.createElement("h2"); h.textContent = g.name;
      box.append(h, ...l.rows.filter((r) => r.group === g.id).map(rowOf));
      return box;
    });
    let quiet = [];
    if (l.quiet && l.quiet.length) {
      const box = document.createElement("div"); box.className = "rows-quiet"; box.hidden = true; box.append(...l.quiet.map(rowOf));
      const q = document.createElement("button"); q.className = "toggle"; q.type = "button";
      q.textContent = "Gone quiet (" + l.quiet.length + ") ▸";
      q.onclick = () => { box.hidden = !box.hidden; q.textContent = "Gone quiet (" + l.quiet.length + ")" + (box.hidden ? " ▸" : " ▾"); };
      quiet = [q, box];
    }
    // A row in a group the list does not name is still drawn, after the named groups.
    const named = new Set((l.groups || []).map((g) => g.id));
    const loose = l.rows.filter((r) => !named.has(r.group)).map(rowOf);
    $("rows").replaceChildren(...groups, ...loose, ...quiet);
    // An issue-key search: the matched ref, and (only for a well-formed ref) a fixed question naming it.
    $("issueRow").hidden = !l.issue;
    $("issueText").textContent = l.issue ? "Matched issue " + l.issue : "";
    $("showIssue").hidden = !(l.issue && ISSUE_REF.test(l.issue) && msg());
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
      const r = await callTool("list_work", Object.assign({ tab }, q ? { q } : {}));
      if (r.isError) { $("listStatus").textContent = short(r, ""); return; }
      // The list card (an issue-key match included) rides in _meta; renderList shows the match.
      if (!(r._meta && r._meta["wardby/list"])) { $("listStatus").textContent = "No list in the reply."; return; }
      render(r);
    } catch (e) { $("listStatus").textContent = e === REFUSED ? "Claude can't reload the list from the card here: ask in the chat." : failed(e); }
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

  // The set bar: every readable member of the set with its words (the web set bar's); clicking one loads it here.
  function renderSet(set) {
    $("setbar").hidden = !set; if (!set) return;
    const name = document.createElement("span"); name.className = "name"; name.textContent = set.name || "Options";
    $("setbar").replaceChildren(name, ...set.members.map((m) => {
      const opens = tools() || msg();
      const b = document.createElement(opens ? "button" : "span"); b.title = m.title;
      b.setAttribute("aria-current", String(m.current));
      const st = document.createElement("span"); st.className = "st"; st.textContent = " · " + m.words;
      b.append(m.label, st);
      if (opens) b.onclick = () => openDoc(m.id);
      return b;
    }));
  }
  // Opening another document loads its card with get_document; a host without tool calls is asked through Claude.
  const OPEN_ASK = "Open Wardby document {id} with get_document.";
  async function openDoc(id, statusEl) {
    const ask = () => fallback(OPEN_ASK.replace("{id}", id), statusEl || $("status"));
    if (!tools()) return ask();
    $("status").textContent = "Loading…";
    try {
      const r = await callTool("get_document", { documentId: id });
      if (r.isError) { (list && !$("listView").hidden ? $("listStatus") : $("status")).textContent = short(r, ""); return; }
      current = 0; render(r); $("status").textContent = "";
    } catch (e) { if (e === REFUSED) { $("status").textContent = ""; return ask(); } $("status").textContent = failed(e); }
  }

  // Choose this option: the web Choose dialog's words. The others stay in the set and read Not chosen (the server's
  // word); the server's ticked candidates go with it (a set with no stage), which a stage ignores.
  const chosenOver = () => card.choose.stage ? card.choose.candidates : card.choose.candidates.filter((c) => c.ticked);
  const CHOOSE_ASK = "I want to choose Wardby document {id} (version {v}) as its stage's choice. Show me what that changes, then call choose_plan_option.";
  const chooseAsk = () => fallback(CHOOSE_ASK.replace("{id}", card.documentId).replace("{v}", String(card.versionNumber)), $("status"));
  RUN.choose_this_option = () => {
    if (!card) return;
    if (!tools()) return chooseAsk();
    // Named: those the choice leaves Not chosen. A stage's choice: every other option; a set with no stage: only the
    // ticked candidates it rejects.
    const others = card.choose ? chosenOver().map((c) => c.title) : [];
    const joined = others.length < 2 ? others.join("") : others.slice(0, -1).join(", ") + " and " + others[others.length - 1];
    const verbs = others.length === 1 ? " stays in the set and reads " : " stay in the set and read ";
    $("chooseTitle").textContent = "Choose " + card.title + "?";
    $("chooseText").textContent = card.title + " becomes this stage's choice." +
      (others.length && card.choose ? " " + joined + verbs + card.choose.notChosen + "." : "");
    $("chooseConfirm").replaceChildren(); withIcon($("chooseConfirm"), "choose").append("Choose " + card.title);
    $("chooseStep").hidden = false;
  };
  $("chooseCancel").onclick = () => { $("chooseStep").hidden = true; };
  $("chooseConfirm").onclick = async () => {
    $("status").textContent = "Choosing…";
    try {
      // A stage's choice rejects nothing; a set with no stage rejects the ticked candidates.
      const reject = card.choose && !card.choose.stage ? chosenOver().map((c) => c.id) : [];
      const me = card.set && card.set.members.find((m) => m.current);
      const r = await callTool("choose_plan_option", { documentId: card.documentId, versionNumber: card.versionNumber, reject }, true);
      $("status").textContent = short(r, "Chose " + (me ? me.label : card.title));
      await refresh();
    } catch (e) {
      if (e === MAYBE_DONE) { $("chooseStep").hidden = true; $("status").textContent = maybeDone("choose_plan_option"); return; }
      if (e !== REFUSED) { $("status").textContent = failed(e); return; }
      $("chooseStep").hidden = true; $("status").textContent = ""; chooseAsk();
    }
  };

  // Ask Claude: a fixed question naming only the document id (never its title or any text a person wrote,
  // so nothing inside a document can speak as the user).
  const ASK = {
    comments: "Summarise the open comment threads on Wardby document {id}: who raised what, and what is still unanswered.",
    changes: "What changed in Wardby document {id} between its latest version and the one before? Use the version list and read both.",
    decide: "Looking at Wardby document {id} and its review state, what still needs deciding, and by whom?",
  };
  async function askClaude(text, statusEl) {
    const el = statusEl || $("status");
    try {
      const r = await request("ui/message", { role: "user", content: [{ type: "text", text }] });
      el.textContent = r && r.isError ? "Claude did not take the question" : "Asked Claude";
    } catch (e) { el.textContent = failed(e); }
  }
  for (const b of document.querySelectorAll("[data-ask]")) b.onclick = () => card && askClaude(ASK[b.dataset.ask].replace("{id}", card.documentId));
  // Approve records the verdict with review_document; a host without tool calls is asked through Claude instead.
  const approveAsk = (id, v) => "Approve version " + v + " of Wardby document " + id + ": call review_document with verdict approve and versionNumber " + v + ".";
  RUN.approve = () => card && approveVersion(card.documentId, card.versionNumber, $("status"), refresh);
  // Request changes and Force approve go through Claude: each needs a note a person writes, so Claude asks for it and
  // records it. The text names only the id and version (fixed wording).
  const CHANGES = "I want to request changes on Wardby document {id}, version {v}. Ask me what should change, then record my verdict with review_document (request_changes on versionNumber {v}) with my answer as the note.";
  RUN.request_changes = () => card && askClaude(CHANGES.replace("{id}", card.documentId).split("{v}").join(String(card.versionNumber)));
  const FORCE = "I want to approve Wardby document {id} without waiting for the other verdicts. Ask me for the note to keep with it, then call force_approve_document with my answer as the note.";
  RUN.force_approve = () => card && askClaude(FORCE.replace("{id}", card.documentId));
  // Start review / Edit reviewers go through Claude, as Request changes does: Claude lists the candidates
  // get_document gives the owner and lets the person pick. The text names only the document id (fixed wording).
  const SUBMIT = {
    start_review: "Submit Wardby document {id} for review. Ask me who should review it: list the review candidates from get_document and let me pick, then call submit_for_review.",
    edit_reviewers: "Change the reviewers of Wardby document {id}. Show me its current reviewers and the review candidates from get_document and let me pick, then call submit_for_review with the new list.",
  };
  RUN.start_review = () => card && askClaude(SUBMIT.start_review.replace("{id}", card.documentId));
  RUN.edit_reviewers = () => card && askClaude(SUBMIT.edit_reviewers.replace("{id}", card.documentId));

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
    if (m.method === "ui/notifications/host-context-changed") setTheme(m.params && m.params.theme);
  });

  new ResizeObserver(() => notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })).observe(document.body);

  request("ui/initialize", { appInfo: { name: "wardby-document-card", version: "0.0.3" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then((r) => {
      caps = (r && r.hostCapabilities) || {};
      setTheme(r && r.hostContext && r.hostContext.theme);
      // A card that arrived before the answer is drawn again with the controls this host allows.
      if (last) render(last);
      notify("ui/notifications/initialized");
    })
    .catch(() => {});
})();
</script></body></html>`;
