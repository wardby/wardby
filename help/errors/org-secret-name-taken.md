---
id: errors/org-secret-name-taken
title: An org secret with this name already exists
summary: set_secret_org_wide was refused because another org-wide secret already has the same name.
audience: operator
tags: [error, secrets, org secret, org_secret_name_taken, set_secret_org_wide]
appliesTo: ">=0.10.2"
---

# An org secret with this name already exists

`org_secret_name_taken` means a wardby owner called `set_secret_org_wide` with
`orgWide: true` on a secret whose name is already used by another org secret.
There is at most one org secret per name, so a name always finds one secret.

1. Make the existing org secret private with `set_secret_org_wide` and
   `orgWide: false`, then open this one.
2. Or have this secret's owner create it under a different name, and open that
   one instead.

See [Org secrets](../org-secrets.md).
