/**
 * The schema documents are edited in: StarterKit (without Underline, which Markdown cannot hold, ruling R16)
 * and GFM tables. The page's editor (web/app/extensions.ts adds plan links on top) and the live-editing server
 * use this one list, so both read and write Markdown the same way.
 */
import type { AnyExtension } from "@tiptap/core";
import { TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";

/**
 * `collab`: live co-editing, which brings its own (Yjs) undo history in place of StarterKit's.
 * `codeBlock`: an extension of StarterKit's code block to use in its place (the page's highlighting one). It must
 * be the same `codeBlock` node, so the schema and the Markdown stay the ones the server uses.
 */
export function editorBaseExtensions(opts: { collab?: boolean; codeBlock?: AnyExtension } = {}) {
  return [
    StarterKit.configure({
      underline: false,
      ...(opts.collab ? { undoRedo: false as const } : {}),
      ...(opts.codeBlock ? { codeBlock: false as const } : {}),
      link: { openOnClick: false, autolink: true, protocols: ["https", "http", "mailto"] },
    }),
    TableKit.configure({ table: { resizable: false } }),
    ...(opts.codeBlock ? [opts.codeBlock] : []),
  ];
}
