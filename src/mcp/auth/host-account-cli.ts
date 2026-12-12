/**
 * `wardby auth host-account list [--subject <s>] | unlink --subject <s> [--provider github|slack]`:
 * the operator's view of principals' linked accounts: code-host identities (GitHub) and the Slack accounts people
 * connect for mention messages. Keyed on Principal.subject, so it works in both auth modes (self-hosted and
 * delegating). Unlinking frees an account to be linked by another principal (linking refuses one already linked
 * elsewhere). An operator can unlink, never link: people link their own accounts.
 */
import { parseArgs } from "node:util";
import type { PrismaClient } from "#prisma";
import { hostIdentityPurpose } from "../../core/host-identity-links.js";
import { HOST_ACCOUNT_PROVIDERS } from "../../providers/review-host/types.js";
import { isPersonalNotifyProvider, personalLinkPurpose } from "../../core/personal-notify/types.js";

const USAGE =
  "Use auth host-account list [--subject <s>] | host-account unlink --subject <s> [--provider github|slack].";

/** The pending link requests to drop with an unlinked account. */
const linkPurpose = (provider: string): string =>
  isPersonalNotifyProvider(provider) ? personalLinkPurpose(provider) : hostIdentityPurpose(provider);

export async function hostAccountCommand(
  args: string[],
  db: PrismaClient,
  output: (value: string) => void = console.log,
): Promise<void> {
  const [action, ...rest] = args;
  if (action !== "list" && action !== "unlink") throw new Error(USAGE);
  const { values } = parseArgs({
    args: rest,
    strict: true,
    allowPositionals: false,
    options: { subject: { type: "string" }, provider: { type: "string" } },
  });
  const provider = values.provider ?? "github";
  if (!(HOST_ACCOUNT_PROVIDERS as readonly string[]).includes(provider) && !isPersonalNotifyProvider(provider))
    throw new Error(`Unknown provider "${provider}".`);
  if (action === "list") {
    const rows = await db.hostIdentity.findMany({
      where: { provider, ...(values.subject ? { principal: { subject: values.subject } } : {}) },
      include: { principal: { select: { subject: true } } },
      orderBy: { linkedAt: "asc" },
    });
    output(
      JSON.stringify(
        rows.map((r) => ({
          subject: r.principal.subject,
          provider: r.provider,
          login: r.login,
          hostUserId: r.hostUserId,
          linkedAt: r.linkedAt,
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (!values.subject) throw new Error("auth host-account unlink requires --subject.");
  const principal = await db.principal.findUnique({ where: { subject: values.subject } });
  if (!principal) throw new Error(`No principal with subject "${values.subject}".`);
  const { count } = await db.hostIdentity.deleteMany({ where: { principalId: principal.id, provider } });
  await db.oAuthLinkRequest.deleteMany({
    where: { principalId: principal.id, purpose: linkPurpose(provider) },
  });
  output(count > 0 ? "Host account unlinked." : "No host account was linked.");
}
