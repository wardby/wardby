/** Warnings stored on a version (DocumentVersion.warnings) and returned by create/publish. Our own text only. */
export type VersionWarning =
  | { kind: "kind"; message: string }
  | { kind: "link"; message: string }
  | { kind: "sanitized"; board: string; message: string }
  | { kind: "size"; board: string; message: string }
  | { kind: "fidelity"; board: string; mismatches: number; samples: string[] }
  /** Buttons, form fields and forms the sanitiser did not keep on board `file` (counts only, never content). */
  | { kind: "controls"; board: string; file: string; buttons: number; fields: number; forms: number };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function controlsText(w: Extract<VersionWarning, { kind: "controls" }>): string {
  const parts = [
    w.buttons ? count(w.buttons, "button", "buttons") : "",
    w.fields ? count(w.fields, "form field", "form fields") : "",
    w.forms ? count(w.forms, "form", "forms") : "",
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  const total = w.buttons + w.fields + w.forms;
  return (
    `${w.file}: ${list} ${total === 1 ? "was" : "were"} turned into plain text or removed ` +
    "(boards are pictures: buttons, forms and fields are not kept). Use a styled <span> or <a> instead."
  );
}

export function warningText(w: VersionWarning): string {
  if (w.kind === "kind" || w.kind === "link") return w.message;
  if (w.kind === "controls") return controlsText(w);
  if (w.kind === "fidelity")
    return `${w.mismatches} style${w.mismatches === 1 ? "" : "s"} may not be editable on board ${w.board}`;
  return `Board ${w.board}: ${w.message}`;
}
