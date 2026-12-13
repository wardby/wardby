---
id: web-sign-in
title: Browser sign-in for document pages
summary: How members sign in to /d/ pages, and the identity-provider web client (WEB_OIDC_CLIENT_ID, redirect URI) a delegating deployment needs.
audience: operator
tags:
  [
    documents,
    sign-in,
    oidc,
    error page,
    sign out,
    WEB_OIDC_CLIENT_ID,
    WEB_OIDC_CLIENT_SECRET,
    WEB_OIDC_SCOPES,
    WEB_OIDC_SUBJECT_CLAIM,
    document_not_found,
    two principals,
    whoami,
    /web/whoami,
    delegating,
  ]
appliesTo: ">=0.10.0"
---

# Browser sign-in for document pages

- Self-hosted auth (`AUTH_PROVIDER=self-hosted`): the page reuses the Wardby login you already have. Nothing to configure.
- Delegating auth (`AUTH_PROVIDER=delegating`): create a second client at your identity provider for the browser (authorization code with PKCE) and set:

| Variable                 | Meaning                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- |
| `WEB_OIDC_CLIENT_ID`     | The web client's ID. Unset turns member sign-in off (share links still work). |
| `WEB_OIDC_CLIENT_SECRET` | Only for a confidential client; leave unset for a public client.              |
| `WEB_OIDC_SCOPES`        | Space-separated; default `openid profile email`.                              |
| `WEB_OIDC_SUBJECT_CLAIM` | The ID token claim the person is read from; default `sub`.                    |

Register the redirect URI `https://<your-host>/web/callback` (the origin of `MCP_CANONICAL_URI`). The client's ID tokens must carry the same `sub` as the access tokens MCP clients get, so both map to one person. The issuer is `AUTH_ISSUER`.

## Browser and MCP sign-in land on different people

If `/d/<id>` answers `document_not_found` for your own documents, or a reviewer gets no Approve button, the browser sign-in made a second Wardby person. Some providers (Okta, for one) always put their own user id in the ID token's `sub`, while the access token's `sub` can be a username. Fix it with `WEB_OIDC_SUBJECT_CLAIM`: add a claim to the web client's ID token carrying the access token's `sub` value, and name it here. The value must be a string, and only administrators should be able to change it: whoever can set it can sign in as that person. A sign-in without a usable value fails with `web_login_failed`; it never falls back to `sub`. The MCP sign-in is unchanged. A second person an earlier browser sign-in made stays in the users list, owning nothing.

## Check who the browser signed you in as

Open `https://<your-host>/web/whoami` in the signed-in browser. It returns your Wardby person (`principal.id`, `principal.subject`, the name you are shown as, the email from your profile), where the subject came from (`signIn.subjectFrom`: `{ "claim": "sub" }` by default, or the claim `WEB_OIDC_SUBJECT_CLAIM` names), and when the session expires. Compare `principal.subject` with the subject your MCP client resolves to: if they differ, the two sign-ins are different people. A share-link guest sees only their own name and the link's document and permission. It never returns the session cookie, the CSRF value, or an identity-provider token (none is kept after sign-in). Without a session it answers `web_session_required` (401).

A sign-in must finish in 10 minutes in the same browser. Sessions end after 12 hours idle or 7 days. Errors: `web_login_not_configured`, `web_login_failed`, `web_login_state_invalid`, `web_csrf_failed`, `web_origin_rejected`. See [Documents](documents.md).

## When a page can't be opened

The browser shows one card: what happened (for example **You can’t open this document**, which never says whether the document exists), **Go to Work**, and the error code. When you are signed in it also says **Signed in as <name> · Sign out**: if that is the wrong person, sign out and sign in as the account the document was shared with. See [Document not found](errors/document-not-found.md) for that case.

## Related

- [Documents](documents.md)
