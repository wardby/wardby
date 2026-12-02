/**
 * Board format v1: the agent contract. The one home of these rules: the send-to-agent task
 * (agent-formats.ts) includes them and help/design-boards-format.md must contain each line
 * (format.test.ts / docs test). Spec "Board format v1", rule 6 included.
 */
export const BOARD_FORMAT_RULES: readonly string[] = [
  "Files: `manifest.json` (`title`, `boards: [{ id, name, file, width }]`, the first board is the start screen) and `boards/<id>.html`; `id` is lowercase letters, digits and `-`, and `file` is `boards/<id>.html`.",
  "No JavaScript: no `<script>`, no `on*=` attributes, no `javascript:` URLs.",
  "All CSS in the file. No external stylesheets, images, fonts or scripts; system fonts; pictures as CSS, emoji, inline SVG or `data:` images.",
  "Responsive: designed at 1280 px wide and must work at 768 and 390 (stack columns, `flex-wrap`, `grid auto-fit/minmax`, media queries).",
  'Links between boards use `href="#board:<id>"`. Every board shows the same header/navigation; the logo links to the first board. Other links may use `https://` or `#`.',
  "CSS variables on `body`, not `:root`; longhand properties when a value uses `var()` (`background-color`, `border-color`, not `background: var(--x)` or `border: 2px solid var(--x)`).",
  "Under 40 KB per board (512 KB is the hard limit).",
  "A board the editor saved has two style blocks: `<style data-wardby-base>` (the CSS as written) and then `<style data-wardby-edits>` (the editor's changes, which win). To change a style on such a board, change it in the edits block; keep both blocks.",
];

/**
 * The two style blocks, for the tools that read or publish a design (MCP get_document and publish_version, native
 * doc_get and doc_publish_version): a colour can sit in either block, so a change made in one block alone may not
 * show. help/design-boards-format.md must contain it (rules-docs.test.ts).
 */
export const STYLE_BLOCKS_NOTE =
  "A board saved in the editor has `<style data-wardby-base>` then `<style data-wardby-edits>`; the edits block wins. A value can be in either block or both, so to change a colour or style use an edit with `all: true` across the file.";

/**
 * The key board rules, for the tools that create or publish a design (MCP create_document and publish_version, native
 * doc_create and doc_publish_version), so an agent reads them before a dry run warns. help/design-boards-format.md must
 * contain it (rules-docs.test.ts).
 */
export const BOARD_PICTURE_NOTE =
  "Boards are pictures: buttons, forms and form fields are turned into text or removed, so draw a button as a styled `<span>` or `<a>`. Scripts and event handlers are removed. External references are refused.";

/**
 * Search ignores case but edits match exactly, for the search tools and the publish tools' `edits` (MCP search_document
 * and publish_version, native doc_search and doc_publish_version). help/design-boards-format.md must contain it.
 */
export const SEARCH_TEXT_NOTE =
  "Each match's `text` is the exact stored text, with its own case and spacing: use it as the edit's `find`.";

export function boardFormatRulesText(): string {
  return BOARD_FORMAT_RULES.map((r, i) => `${i + 1}. ${r}`).join("\n");
}
