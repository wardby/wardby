// The lowlight instance the document page and the PDF export both highlight code with: highlight.js's common
// languages. A block with no language, or one lowlight does not know (```mermaid, ```env), stays plain:
// `highlightAuto`, which would guess by running every grammar, returns the text unhighlighted instead.
//
// Plain JavaScript with its own declaration file (lowlight.d.mts) on purpose: highlight.js's type file carries
// `/// <reference lib="dom" />`, which would pull the browser's DOM types into the server's compilation if
// server code imported lowlight's types. Copied into dist/ by scripts/copy-build-modules.mjs.
import { common, createLowlight } from "lowlight";

const base = createLowlight(common);

export const lowlight = {
  ...base,
  highlightAuto: (value) => ({
    type: "root",
    children: [{ type: "text", value }],
    data: { language: undefined, relevance: 0 },
  }),
};
