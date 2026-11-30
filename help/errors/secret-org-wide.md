---
id: errors/secret-org-wide
title: Secret is org-wide and cannot be deleted
summary: delete_secret was refused because the secret is shared org-wide; a wardby owner must make it private first.
audience: operator
tags: [error, secrets, org secret, secret_org_wide, delete_secret]
appliesTo: ">=0.10.2"
---

# Secret is org-wide and cannot be deleted

`secret_org_wide` means `delete_secret` was called on a secret that is shared
with every owner. Other owners' agents and MCP servers may depend on it, so it
cannot be deleted while it is org-wide.

1. A wardby owner calls `set_secret_org_wide` with `orgWide: false`. This
   detaches it from other owners' agents.
2. The secret's owner then calls `delete_secret` again.

See [Org secrets](../org-secrets.md).
