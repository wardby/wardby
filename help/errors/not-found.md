---
id: errors/not-found
title: Page not found (not_found)
summary: There is no page or API route at this address on your Wardby server.
audience: operator
tags: [error, not_found, page not found, 404, unknown address, web, help pages]
appliesTo: ">=0.12.0"
---

# not_found

`not_found` (HTTP 404). Nothing on the server answers at this address. Usually the link was typed by hand, cut short when it was copied, or points at a page from an older or newer release.

What you see depends on who asks:

- **A browser** opening an address under `/d/` or `/web/` that is no page gets **Page not found**: there is no page at this address, check the link or go back to Work. It has a **Back to Work** link and the code at the bottom.
- **An address under `/web/help/`** that is no article gets the help's own "not found" page, with the search box and a link to all help. `/web/help/errors/` lists every error code's article.
- **The JSON API** (`/d/api/…`) and other clients get `{"error":"not_found"}`. Addresses outside `/d/`, `/s/` and `/web/` always answer this way.

What to do:

1. Check the address. A document's page is `/d/<documentId>`; take the id from `list_documents` or open the document from Work.
2. For a document that exists but is not shared with you, the page says **You can't open this document** instead: see [Document not found](document-not-found.md).
3. For help, start from `/web/help/` or use `search_help`.

## Related

- [Approve or request changes in the browser](../review-in-the-browser.md)
- [Find work on the Work page](../work-index-in-the-browser.md)
- [Work not found](work-not-found.md)
- [Document not found](document-not-found.md)
