/**
 * `text` cut to at most `max` UTF-16 units followed by "…", or unchanged when it fits. Never splits a surrogate pair:
 * a cut that would end on a high surrogate drops it too. Shared by the publish diff and the document outline.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, end)}…`;
}
