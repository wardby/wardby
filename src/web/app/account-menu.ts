/**
 * The top bar's account control on the document, design and work pages: a round button with the person's initials
 * that opens a menu saying who is signed in, with Sign out. It replaces the "Signed in as <name>" text and the
 * Sign out button, which took the room the review status needs (critic feedback on the Review tab). The menu is the
 * shared overflow menu (overflow-menu.ts): keyboard, Escape and click-outside behave the same.
 */
import { overflowMenu } from "./overflow-menu.js";

/** "Dana Owner" → "DO": the first letters of the first and last words; one letter for one word; "?" for none. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** Who the account is, as the menu and the button's name say it: a guest is marked as one. */
const whoText = (name: string, guest: boolean): string => (guest ? `${name} (guest)` : name);

export function accountMenu(o: { name: string; guest: boolean; onSignOut: () => void }): HTMLElement {
  const who = whoText(o.name, o.guest);
  const header = o.guest ? who : `Signed in as ${who}`;
  return overflowMenu({
    label: `Account: ${who}`,
    focusKey: "account-menu",
    button: { content: initialsOf(o.name), className: "account-button", title: header },
    header,
    items: [{ label: "Sign out", key: "sign-out", onChoose: o.onSignOut }],
  })!;
}
