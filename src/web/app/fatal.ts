/** A page the app cannot draw: the same card as the server's error pages (src/web/error-page.ts), with a way on. */
import { clear, h } from "./dom.js";

export function fatalPage(root: HTMLElement, title: string, message: string, opts: { onWork?: boolean } = {}): void {
  clear(root);
  const next = opts.onWork
    ? h("button", { type: "button", class: "primary", onClick: () => location.reload() }, "Reload")
    : h("a", { class: "primary", attrs: { href: "/d/" } }, "Go to Work");
  root.append(
    h(
      "main",
      { class: "err-page" },
      h(
        "div",
        { class: "err-card" },
        h("h1", {}, title),
        h("p", {}, message),
        h("div", { class: "err-actions" }, next),
      ),
    ),
  );
}
