/**
 * What a document that can't be opened says (#721 R16 4.8, C7): the reason and a way forward, the same for a missing
 * document and one the reader may not open, so it never confirms that a document exists. One wording for the web page
 * and MCP. Fixed text only: no title, owner or id.
 */
export const DOCUMENT_UNAVAILABLE_TITLE = "You can't open this document";
/** The reason: nothing at this address is shared with the reader. */
export const DOCUMENT_UNAVAILABLE_TEXT =
  "Nothing at this address is shared with you: the document may not exist, or its owner has not shared it with you.";
/** The way forward. */
export const DOCUMENT_UNAVAILABLE_NEXT =
  "Ask the person who sent you the link to share it with you, then open the link again.";
/** A signed-in reader's own account, for the case where it was shared with another of theirs. */
export const signedInAsText = (name: string): string =>
  `You are signed in as ${name}. If it was shared with another of your accounts, sign in with that one.`;
/** MCP's document_not_found, after the code: the same reason, the way forward in tool terms. */
export const DOCUMENT_NOT_FOUND_TOOL_TEXT =
  "nothing with this id is shared with you: the document may not exist, or its owner has not shared it with you. Check the id (documentId from list_documents or list_work); if someone sent it to you, ask them to share it with you (grant_access at read, or a share link).";
