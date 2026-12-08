/**
 * Shared CSS for wardby's server-rendered pages: the self-hosted OAuth
 * browser flow (auth/self-hosted/browser.ts), the secret-entry form
 * (tools/secret-elicitation-form.ts) and the OAuth callback page. They are
 * publicly reachable, dependency-free surfaces — no CDN fonts, no external
 * stylesheets, no external images — so this module is the one inline
 * stylesheet each page embeds in its own `<style>` tag rather than a `<link>`.
 *
 * The tokens are the web app's own (src/web/app/styles.css, DESIGN.md): its
 * background, surface, border, text and muted greys, one blue accent, and the
 * system font, in light and dark (#721 4g). A sign-in page reads as the app
 * the person is signing in to, not as a second product.
 */
export const PAGE_STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --surface: #ffffff;
  --border: #d6dae1;
  --text: #1b1f27;
  --muted: #5d6675;
  --accent: #2f6fed;
  --accent-text: #ffffff;
  --bad: #c62828;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #14171c;
    --surface: #1c2027;
    --border: #2f3541;
    --text: #e6e9ef;
    --muted: #9aa3b2;
    --accent: #6c9bff;
    --accent-text: #0c1018;
    --bad: #ff8a80;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--text);
  background: var(--bg);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 14px;
}
.card {
  width: 100%;
  max-width: 420px;
  padding: 28px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
}
.kicker {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}
h1 {
  margin: 0 0 10px;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.25;
}
p { margin: 0 0 18px; color: var(--muted); font-size: 14px; line-height: 1.55; }
p:last-child { margin-bottom: 0; }
p strong { color: var(--text); }
label { display: block; margin-bottom: 16px; font-size: 13px; font-weight: 600; color: var(--text); }
input[type="password"] {
  display: block;
  width: 100%;
  margin-top: 6px;
  padding: 10px 12px;
  font-size: 16px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
}
input[type="password"]:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
button {
  width: 100%;
  min-height: 40px;
  margin-top: 4px;
  padding: 0 16px;
  font: inherit;
  font-weight: 600;
  color: var(--accent-text);
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: 999px;
  cursor: pointer;
}
button:hover { background: color-mix(in srgb, var(--accent) 88%, black); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.actions { display: flex; gap: 10px; margin-top: 4px; }
.actions button { margin-top: 0; }
.actions button[value="deny"] {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
  border-color: transparent;
}
.actions button[value="deny"]:hover { background: color-mix(in srgb, var(--text) 12%, transparent); }
#auth-error { margin: 16px 0 0; color: var(--bad); font-size: 13px; min-height: 1em; }
`;
