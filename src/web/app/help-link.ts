/**
 * The "Help" link (#721 D1): the matching article of this release's help (the server's /web/help/<id>, the same
 * articles search_help and get_help_article read), opened in a new tab so the page stays as it is.
 */
import { HELP_LINK_TEXT, helpLinkLabel } from "../../core/work/state.js";
import { h } from "./dom.js";

/** The page address of a help article. */
export const helpHref = (articleId: string): string => `/web/help/${articleId}`;

export function helpLink(articleId: string, topic: string, cls = "help-link"): HTMLAnchorElement {
  return h(
    "a",
    {
      class: cls,
      attrs: { href: helpHref(articleId), target: "_blank", rel: "noopener" },
      aria: { label: helpLinkLabel(topic) },
    },
    HELP_LINK_TEXT,
  );
}
