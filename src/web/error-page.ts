/**
 * The page a browser gets when a page route fails: a card that says what happened in plain words, Go to Work, the
 * fixed error code (the help article's name), and who is signed in with a Sign out. It carries only a fixed code
 * and fixed wording, never an error message, and never says whether a document exists.
 */
import { escapeHtml } from "../core/html-escape.js";
import { faviconLink } from "./favicon.js";
import { THEME_BOOT } from "./theme-boot.js";

export interface ErrorPageText {
  title: string;
  line: string;
}

const NOT_SHOWN: ErrorPageText = {
  title: "This page can’t be shown",
  line: "Something went wrong on the server. Reload to try again.",
};

const BY_CODE: Record<string, ErrorPageText> = {
  document_not_found: {
    title: "You can’t open this document",
    line: "It doesn’t exist, or it isn’t shared with you. Ask its owner to add you, or open it from a share link.",
  },
  not_found: {
    title: "Page not found",
    line: "There is no page at this address. It may have been moved, or the link has a typo.",
  },
  share_link_invalid: {
    title: "This share link doesn’t work",
    line: "It may have expired or been turned off. Ask the person who shared it for a new link.",
  },
  web_login_failed: {
    title: "Sign-in didn’t finish",
    line: "Go back to the page you were opening and sign in again.",
  },
  web_login_not_configured: {
    title: "Sign-in isn’t set up",
    line: "This server has no sign-in for browsers yet. Ask an admin to set it up.",
  },
  web_assets_missing: {
    title: "This page can’t be shown",
    line: "The server is missing its page files. Ask an admin to rebuild or redeploy it.",
  },
};
BY_CODE.share_link_not_found = BY_CODE.share_link_invalid;

const FORBIDDEN: ErrorPageText = {
  title: "You don’t have access to this page",
  line: "Your account can’t open it. Ask its owner for access.",
};

/** The wording for a fixed error code; an unknown code falls back by its status. */
export function errorPageText(code: string, status: number): ErrorPageText {
  const known = Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : undefined;
  if (known) return known;
  if (status === 403) return FORBIDDEN;
  if (status === 404) return BY_CODE.not_found;
  return NOT_SHOWN;
}

export interface ErrorPageInput {
  code: string;
  status: number;
  nonce: string;
  /** The app stylesheet when this build has one, so the card looks like the rest of wardby. */
  css: { href: string; integrity?: string | null } | null;
  /** A member signed in on this browser: their name, and what Sign out posts with. */
  signedIn?: { name: string; csrf: string; logoutUrl: string } | null;
}

/** Posts the sign-out with the session's CSRF value, then goes to Work (which asks to sign in again). */
const SIGN_OUT =
  'document.querySelectorAll("button[data-logout]").forEach(function(b){b.addEventListener("click",function(){' +
  'b.disabled=true;fetch(b.dataset.logout,{method:"POST",headers:{"x-wardby-csrf":b.dataset.csrf},credentials:"same-origin"})' +
  '.finally(function(){location.href="/d/"})})})';

export function errorPageHtml(i: ErrorPageInput): string {
  const text = errorPageText(i.code, i.status);
  const nonce = escapeHtml(i.nonce);
  const css = i.css
    ? `<link rel="stylesheet" href="${escapeHtml(i.css.href)}"${i.css.integrity ? ` integrity="${escapeHtml(i.css.integrity)}" crossorigin="anonymous"` : ""}>`
    : "";
  const who = i.signedIn
    ? `<p class="err-who muted">Signed in as ${escapeHtml(i.signedIn.name)} · ` +
      `<button type="button" class="link" data-logout="${escapeHtml(i.signedIn.logoutUrl)}" data-csrf="${escapeHtml(i.signedIn.csrf)}">Sign out</button></p>`
    : "";
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(text.title)} · Wardby</title>` +
    faviconLink("work") +
    css +
    `<script nonce="${nonce}">${THEME_BOOT}</script>` +
    '</head><body><main class="err-page"><div class="err-card">' +
    `<h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(text.line)}</p>` +
    '<div class="err-actions"><a class="primary" href="/d/">Go to Work</a></div>' +
    `<p class="err-code muted">Error code: <code>${escapeHtml(i.code)}</code></p>` +
    who +
    `</div></main><script nonce="${nonce}">${SIGN_OUT}</script></body></html>`
  );
}
