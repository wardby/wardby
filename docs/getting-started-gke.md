# Getting started on GKE

This is the supported Google Cloud deployment path for Wardby. It creates a
GKE Autopilot cluster, Artifact Registry, private-IP Cloud SQL for PostgreSQL,
isolated coding workers, an HTTPS Gateway, and the Wardby control plane.
Before accepting production work, complete the
[release verification](release-verification.md) and
[security deployment](security-deployment.md) checks.

The older `deploy/gcp` Cloud Run module is deprecated. New deployments should
use `deploy/gke` and the `gke-autopilot` Kubernetes overlay described here.

> This deployment creates billable Google Cloud resources. Use a dedicated
> project, review `terraform plan`, configure budgets and alerts, and understand
> the teardown procedure before applying it.

## Architecture

- The Wardby control plane and coding proxy run in GKE Autopilot.
- Each Codex or Claude Code coding run uses an ephemeral gVisor-backed pod;
  Claude Code adds a tool-runner sidecar in that pod.
- Native agents set to sandbox mode run in single-use gVisor pods behind the
  native gateway (see "Native sandbox" below).
- Cloud SQL PostgreSQL has no public IP and is reached through private services
  access on the cluster's VPC.
- Runtime, migration, and worker images are stored in Artifact Registry and
  deployed by immutable digest. The worker images published are the default
  `node` toolchain and one `node-python` image per Python version (pytest, ruff,
  uv and poetry, with `python` set to 3.12, 3.13 or 3.14; the other versions
  stay installed for uv).
  Coding agents select a `node-python` image with `toolchain: "node-python"` and
  `toolchainVersion: "3.12"`, `"3.13"` or `"3.14"`.
- A global GKE Gateway terminates TLS with Certificate Manager and applies a
  Cloud Armor rate-limit policy.
- Namespace RBAC and default-deny network policies constrain the launcher,
  proxy, control plane, and worker pods.
- Native runs use the durable executor (`EXECUTOR=dbos`), so a run survives
  the control-plane pod being preempted or rescheduled. See "Durable executor"
  below.

The Kubernetes launcher runs both Codex and Claude Code coding workers; see
[Coding worker isolation](coding-worker-isolation.md#pod-layout) for the
Claude Code pod's extra tool-runner sidecar and its image requirements.

## 1. Prerequisites

Install and authenticate:

- Google Cloud CLI (`gcloud`)
- Terraform 1.10 or newer
- Docker with the `buildx` plugin and `linux/amd64` build support
- `kubectl`
- Helm 3 or later (installs External Secrets Operator)
- Node.js 24 and npm
- `curl`, `openssl` and `base64` (the database grants step uses them)

You also need:

- a Google Cloud project with billing enabled;
- a DNS hostname you control, such as `wardby.example.com`;
- an OpenAI API key and an Anthropic API key (the current deployment script
  provisions both proxy routes);
- a dedicated GitHub App installed on the repositories coding agents may use;
  and
- permission to create GKE, Cloud SQL, networking, Artifact Registry,
  Certificate Manager, and Cloud Armor resources.

Clone the repository because the cloud deployment assets are not exposed as an
`npx` deployment command:

```sh
git clone https://github.com/wardby/wardby.git
cd wardby
corepack enable
pnpm install --frozen-lockfile
```

Authenticate both Terraform and Docker:

```sh
gcloud auth login
gcloud auth application-default login
gcloud config set project YOUR_PROJECT_ID
gcloud auth configure-docker YOUR_REGION-docker.pkg.dev
```

## 2. Enable Google Cloud APIs

```sh
gcloud services enable \
  artifactregistry.googleapis.com \
  certificatemanager.googleapis.com \
  cloudresourcemanager.googleapis.com \
  compute.googleapis.com \
  container.googleapis.com \
  iam.googleapis.com \
  networksecurity.googleapis.com \
  secretmanager.googleapis.com \
  servicenetworking.googleapis.com \
  sqladmin.googleapis.com
```

API enablement can take several minutes to propagate.

## 3. Configure Terraform

```sh
cp deploy/gke/terraform.tfvars.example deploy/gke/terraform.tfvars
```

Set `project_id`, `region`, and the VPC/subnetwork. The selected network **must
be the network used by the cluster** because private-services peering is not
transitive.

Use a remote Terraform backend for shared or production deployments: state
tracks real infrastructure, and losing it is expensive to reconstruct even
though it holds no secret. Every workload logs in through Cloud SQL IAM, so
state contains no database password; Terraform creates the Secret Manager
secrets empty too.

Review before applying:

```sh
terraform -chdir=deploy/gke init
terraform -chdir=deploy/gke validate
terraform -chdir=deploy/gke plan
terraform -chdir=deploy/gke apply
```

Terraform creates the Autopilot cluster with the standard Gateway API channel,
Artifact Registry, private service range, Cloud SQL instance, database, and
database user.

Fetch the cluster context and verify the Gateway classes:

```sh
$(terraform -chdir=deploy/gke output -raw kubectl_context_command)
kubectl get gatewayclass
```

`gke-l7-global-external-managed` must report `ACCEPTED=True` before continuing.
Google notes that Gateway API enablement can take significant time to reconcile.

## 4. Prepare secrets

Create `.env.local` at the repository root and keep it untracked:

```dotenv
OPENAI_API_KEY="..."
ANTHROPIC_API_KEY="..."
SECRET_APP_KEY="64_HEX_CHARACTERS"
GITHUB_APP_ID="..."
GITHUB_APP_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----
...
-----END PRIVATE KEY-----"
GITHUB_APP_CLIENT_ID="..."
GITHUB_APP_CLIENT_SECRET="..."
```

To let native agents use Google Gemini models, optionally add a Google AI
Studio key as `GEMINI_API_KEY="..."`; `up.sh` seeds it as `gemini-api-key` and
syncs it into a separate Secret, `wardby-gemini-env`, that only the control
plane and native gateway read. For Vertex AI instead, set
`vertex_ai_enabled = true` in `terraform.tfvars` (see
[Google Gemini](models.md#google-gemini)).

`GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` are the App's OAuth
Client ID (not the App ID) and a client secret generated under the App's
**Client secrets**. Users link their GitHub accounts with them, which is how
wardby checks that an agent's owner may use a repository. Also set the App's
**Callback URL** to `https://<your hostname>/hosts/github/user-callback` and
leave **Request user authorization (OAuth) during installation** unchecked; see
[code-review-agents.md](code-review-agents.md#registering-the-github-app).
Seeding stops, with nothing written, if either value is missing.

To connect [Jira Cloud](jira-agents.md), also add its five settings. They are
optional, but all or none: seeding stops, with nothing written, if only some
are set.

```dotenv
WARDBY_JIRA_SITE_URL="https://your-site.atlassian.net"
WARDBY_JIRA_API_BASE_URL="https://api.atlassian.com/ex/jira/<cloudId>"
WARDBY_JIRA_API_TOKEN="..."
WARDBY_JIRA_API_TOKEN_EXPIRES_AT="YYYY-MM-DD"
WARDBY_JIRA_WEBHOOK_SECRET="..."
```

Point the Jira webhook at `https://<your hostname>/hosts/jira/events`. When
all five are in Secret Manager, `up.sh` syncs them into a separate Secret,
`wardby-jira-env`, that only the control plane reads; when none is, it leaves
that Secret out. `WARDBY_JIRA_EPIC_LINK_FIELD` is not a secret and is not
seeded: add it to the control plane's `env` in
`deploy/kind-coding/manifests/overlays/gke-autopilot/control-plane.yaml` if you
need it.

To post [workflow notifications to Slack](slack-notifications.md), also add the
Slack app's bot token. This requires Wardby 0.6.0 or later. It is optional:

```dotenv
WARDBY_SLACK_BOT_TOKEN="xoxb-..."
```

When it is in Secret Manager, `up.sh` syncs it into a separate Secret,
`wardby-slack-env`, that only the control plane reads; when it is not, it
leaves that Secret out and Slack stays off. `WARDBY_SLACK_CUSTOMIZE` and
`WARDBY_SLACK_API_BASE_URL` are not secrets and are not seeded: add them to the
control plane's `env` in the same `control-plane.yaml` if you need them. If you
later remove the bot token, remove these two entries too: the control plane
refuses to start with either one set and no token.

To send [mention messages](slack-notifications.md#mention-messages-direct-messages)
(a Slack direct message when someone is @-mentioned in a document comment), also
add the Slack app's client id and secret, from the app's **Basic Information →
App Credentials**:

```dotenv
WARDBY_SLACK_CLIENT_ID="..."
WARDBY_SLACK_CLIENT_SECRET="..."
```

Set both or neither, and only with `WARDBY_SLACK_BOT_TOKEN`: `seed-secrets.mjs`
stops with nothing written if only one is set, or if the bot token is missing.
When both are in Secret Manager, `up.sh` adds them to the same
`wardby-slack-env` Secret, and **Connect Slack** appears in the account menu.
Also add the redirect URL to the Slack app, as
[Turn it on](slack-notifications.md#turn-it-on) describes.

`WARDBY_GITHUB_ALLOWED_ACCOUNTS` (optional, not a secret) adds GitHub accounts
the App serves besides its owner. Pass it to `up.sh` on every run, for example
`WARDBY_GITHUB_ALLOWED_ACCOUNTS=acme-labs WARDBY_HOSTNAME=app.example.com deploy/gke/up.sh`;
a run without it serves only the App's owner. `up.sh` gives the same value to
the control plane and to the native sandbox gateway, which runs sandboxed
agents' repository tools. See
[Which accounts the App serves](code-review-agents.md#which-accounts-the-app-serves-wardby_github_allowed_accounts).

`WARDBY_MOBILE_ENABLED=true` (optional, not a secret) lets the Wardby mobile app
sign in to the self-hosted OAuth server. Pass it to `up.sh` on every run, the
same way as `WARDBY_GITHUB_ALLOWED_ACCOUNTS`; a run without it turns mobile
sign-in off. It works for normal and low-power deploys. White-label builds that
use their own redirect URI add `WARDBY_MOBILE_REDIRECT_URI` to the control
plane's `env` themselves. See the help article `mobile-app`.

`WARDBY_MENTION_EXPLANATIONS=false` (optional, not a secret) stops the GitHub
App replying to say why a mention started nothing; pass it to `up.sh` on every
run, the same way. See
[What a linked review agent does](code-review-agents.md#what-a-linked-review-agent-does).

`WARDBY_RUN_STEPS` (`off`, `summary` or `detail`) and `RUN_STEP_RETENTION_DAYS`
(1 to 3650) are optional, not secrets. Pass them to `up.sh` on every run, the
same way; unset keeps the server defaults (`summary`, 30 days). `up.sh` adds the
ceiling to the control plane, the coding proxy and the native gateway, and the
retention to the control plane and the native gateway. See
[Run steps](debugging-agent-runs.md#run-steps).

Generate `SECRET_APP_KEY` with:

```sh
openssl rand -hex 32
```

`.env.local` is only the **first-time source**. On its first run `up.sh`
copies each value into Google Secret Manager, over stdin and never in a process
argument, and External Secrets Operator syncs them into the cluster from then
on. A value already in Secret Manager is never overwritten, so after the first
deployment Secret Manager is the source of truth. You can then remove the
production values from `.env.local`.

External Secrets Operator runs as three small pods in the `external-secrets`
namespace. `deploy/gke/eso-values.yaml` requests 100m CPU and 256 MiB of
memory for each (memory limited to the same), because Autopilot bills a pod
that requests nothing at 500m CPU and 2 GiB. If one is ever restarted for
exceeding its memory limit, raise the limit and request together in that file
and re-run `up.sh`; the Secrets it already synced are unaffected.

Redeploying onto a cluster that already runs Wardby carries its existing
`SECRET_APP_KEY` and login signing keys over, so stored credentials still
decrypt and nobody has to sign in again.

## 5. Prepare the public edge

The committed Gateway expects three global resources named
`wardby-control-plane`: a static address, Certificate Manager certificate map,
and Cloud Armor security policy.

Reserve the address and create the policy:

```sh
gcloud compute addresses create wardby-control-plane --global
gcloud compute security-policies create wardby-control-plane
gcloud compute security-policies rules create 1000 \
  --security-policy=wardby-control-plane \
  --src-ip-ranges='*' \
  --action=throttle \
  --rate-limit-threshold-count=300 \
  --rate-limit-threshold-interval-sec=60 \
  --conform-action=allow \
  --exceed-action=deny-429 \
  --enforce-on-key=IP
```

Create a DNS authorization for your hostname:

```sh
gcloud certificate-manager dns-authorizations create wardby-control-plane \
  --domain=wardby.example.com
gcloud certificate-manager dns-authorizations describe wardby-control-plane
```

Add the returned `dnsResourceRecord` CNAME to your DNS provider. Then create
the certificate and map:

```sh
gcloud certificate-manager certificates create wardby-control-plane \
  --domains=wardby.example.com \
  --dns-authorizations=wardby-control-plane
gcloud certificate-manager maps create wardby-control-plane
gcloud certificate-manager maps entries create wardby-control-plane \
  --map=wardby-control-plane \
  --certificates=wardby-control-plane \
  --hostname=wardby.example.com
```

Wait for the certificate and map entry to become active. These steps follow
Google's [Certificate Manager DNS-authorization
procedure](https://cloud.google.com/certificate-manager/docs/deploy-google-managed-dns-auth)
and [GKE Gateway guidance](https://cloud.google.com/kubernetes-engine/docs/how-to/deploying-gateways).

## 6. Deploy Wardby

The deployment script is idempotent. It converges Terraform, builds and pushes
`linux/amd64` images, resolves immutable digests, seeds Secret Manager and installs External Secrets Operator to sync it,
renders the GKE overlay, and waits for the proxy and control plane:

```sh
WARDBY_HOSTNAME=wardby.example.com deploy/gke/up.sh
```

Set `WARDBY_HOSTNAME`, not `HOSTNAME`: shells set `HOSTNAME` to the machine's own
name, so the script no longer reads it. It refuses a hostname with no dot, or a
local name such as `*.lan`, `*.local`, or `*.internal`. If you deployed with an
earlier version using `HOSTNAME=...`, pass the same value as `WARDBY_HOSTNAME`.

If the cluster is already published on a different hostname, the script stops
before building anything: moving the hostname breaks DNS, every client's
configured endpoint, and every issued token. In a terminal it asks you to type
the new hostname; elsewhere, set `WARDBY_HOSTNAME_CHANGE` to the new hostname to
confirm the move.

Point the hostname's public A record at the reserved address:

```sh
gcloud compute addresses describe wardby-control-plane \
  --global --format='value(address)'
```

Allow DNS and the managed certificate to converge before treating an HTTPS
failure as an application failure.

On a brand-new project, run `terraform apply` and then
`bootstrap-database-iam.sh` once before the first `up.sh`: the bootstrap has to
grant the migrator before any migration can run. See "Database login" below
for the exact order.

To manage the workloads with Helm instead of `up.sh`'s overlay, see
[Install with Helm](install-helm.md); the Terraform, database and secrets
steps above still apply.

### Database login

Each workload authenticates to Cloud SQL as its own Google service account,
through the Cloud SQL Auth Proxy, via Workload Identity from one Kubernetes
service account. What each may do inside the database comes from a `NOLOGIN`
group role in `deploy/gke/database-grants.sql`:

| Workload       | Google service account   | Kubernetes service account | May do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------------------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Control plane  | `<name_prefix>-app`      | `wardby-control-plane`     | `wardby_app`: read/write every table, including the durable executor's in schema `dbos`; never change a schema                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Coding proxy   | `<name_prefix>-proxy`    | `wardby-coding-proxy`      | `wardby_proxy`: its budget ledger (`CodingProxySession`/`CodingProxyRequest`/`RunModelUsage`: read, insert, update), the package registry's tables (`RegistryAllowance`, `RegistryFetch`, `RegistryAuditRecord`, `RegistryVersionFact`, `RegistryApprovedVersion`, `RegistryPlanRefusal`: read and insert only; `RegistryReservation`, the per-download reservations: read, insert, update, delete), the dependency cache's `DependencySnapshot` (read, insert, update, delete) and `DependencyUploadClaim` (read, insert, delete), update `tokensIn`, `tokensOut`, `costUsd` and `turns` on `Run` and read only its `id`, read only the `runId`, `packageAllowlist`, `packagePolicy`, `repository`, `workerImage`, `toolImage`, `dependencyCache` and `packageAuditMode` columns of `CodingRun`, and, where the Substrate tables exist, read `SubstrateRun` (the dependency cache reads it on every launcher) and update only its `toolSeq`, `nextChannel`, `relayBytes` and `updatedAt` columns, and read, insert and delete `SubstrateRelayEvent` |
| Native gateway | `<name_prefix>-gateway`  | `wardby-native-gateway`    | Member of `wardby_app`: the same data access as the control plane, under its own login (see [Native sandbox](#native-sandbox))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Migrations     | `<name_prefix>-migrator` | `wardby-migrator`          | Acts as the table owner (`SET ROLE`), so `prisma migrate deploy` and `dbos schema` can alter and create tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`deploy/gke/bootstrap-database-iam.sh` applies the grants as the built-in
owner, from a short-lived Job inside the cluster. `up.sh` runs it on every
deploy, after the migrations and before the rollout (see
[Upgrading an existing deployment](#upgrading-an-existing-deployment)); you
run it by hand only on a brand-new project, below, or with `--check`. The
grants run in one transaction, so a statement the database refuses leaves
nothing applied.

The built-in owner is not a Terraform resource: `bootstrap-database-iam.sh`
creates it if it's missing, sets a one-time password on it through the Cloud
SQL Admin API, uses that password once to apply the grants, and resets it to
a value nobody holds on every exit, including a failed grant. No password is
ever stored, printed, or passed as a process argument.

A brand-new project runs, in this order:

1. `terraform -chdir=deploy/gke apply` — creates the cluster, the instance
   and the four IAM database users. Run it yourself rather than through
   `up.sh`, which would go on to the migrations before the migrator has its
   grants.
2. `deploy/gke/bootstrap-database-iam.sh` — fetches the cluster's kubectl
   credentials if you don't have them yet, creates the owner, and applies the
   migrator's (and the app's) grants. Grants on tables that don't exist yet
   are skipped: expected.
3. `deploy/gke/up.sh` — applies the migrations, then the grants again (now
   that every table exists), then rolls out and passes every check.

`bootstrap-database-iam.sh --check` runs the grants inside a transaction that
is then rolled back, and reports success or the exact statement the database
refused, without changing any grant. Use it to see why a grants step failed.

`connector_enforcement` (the Cloud SQL instance setting) defaults to
`REQUIRED`: it refuses any connection that does not come through the Auth
Proxy or a Cloud SQL connector, and with port 5432 to the instance closed in
every NetworkPolicy, there's no route left for a plain Postgres connection to
even attempt. Leave it at the default.

## 7. Verify

```sh
kubectl -n wardby-coding get pods
kubectl -n wardby-coding get gateway,httproute
kubectl -n wardby-coding describe gateway wardby-control-plane

curl -sS -o /dev/null -w '%{http_code}\n' \
  https://wardby.example.com/.well-known/oauth-protected-resource
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  https://wardby.example.com/mcp
```

The discovery request should return `200`; an unauthenticated MCP
`initialize` request should return `401`. Send the JSON body: without it the
server answers `415`, because it checks the content type before the token.

Create the first self-hosted login credential. It is printed once.
`--role admin` makes this operator account an admin. Only admins can use all
the privileged operations: `make_owner`, BYO `workerImageRef`, package
approval, service catalog changes, model catalog changes, and host providers
(`hosts:admin`). A `package-approver` can approve packages only, a
`service-manager` can change the service catalog only, a `model-manager` can
change the model catalog only, a `host-manager` can manage host providers
only, and a `viewer` can read the admin viewer API only. Users created without
`--role` have no roles. See
[roles and privileged operations](security-deployment.md#roles-and-privileged-operations).

```sh
kubectl exec -n wardby-coding deploy/wardby-control-plane \
  -c control-plane -- \
  node dist/cli.js auth user create --subject YOUR_SUBJECT --role admin
```

When you upgrade a deployment created before roles existed, every existing
user has no roles, including you. Grant the admin role to yourself, then
reconnect your MCP client:

```sh
kubectl exec -n wardby-coding deploy/wardby-control-plane \
  -c control-plane -- \
  node dist/cli.js auth user grant --subject YOUR_SUBJECT --role admin
```

The deployment helper configures Wardby's self-hosted authorization server by
default. To use your organization's OAuth/OIDC provider instead, configure the
control-plane secret for delegated authentication and follow
[Bring your own identity provider](getting-started-identity-provider.md). In
delegated mode, users and clients belong to the external provider and you do
not create Wardby login credentials.

Run the coding boundary preflight inside the configured control-plane pod:

```sh
kubectl exec -n wardby-coding deploy/wardby-control-plane \
  -c control-plane -- \
  node dist/cli.js coding preflight
```

Before production use, complete the [release verification](release-verification.md)
and [security deployment](security-deployment.md) checklists.

## 8. Operate and update

Re-run `deploy/gke/up.sh` after a source or configuration change. It rebuilds
images, pushes them, substitutes immutable digests, leaves Secret Manager values
as they are, waits for rollouts, and then checks the public endpoint: discovery
must answer `200` and an unauthenticated MCP request `401`, or the deploy fails.

`up.sh` builds every image in one `docker buildx bake` run
(`deploy/gke/docker-bake.hcl`), so Docker's `buildx` plugin is required (Docker
Desktop includes it). The images build concurrently, and the stages that only
compile JavaScript run on your machine's own architecture, so building the
`linux/amd64` images from an arm64 machine emulates only what actually ships.

`up.sh` adds the cluster to your kubeconfig and makes it the current context, as
`gcloud container clusters get-credentials` does. From then on it works from its
own one-cluster copy of that context, so switching contexts in another terminal
while a deploy runs doesn't send its later steps to a different cluster. The
copy is readable only by you and is removed when `up.sh` exits. Don't run two
deploys of the same cluster at once: the second stops at its first Helm step
with `another operation (install/upgrade/rollback) is in progress`.

A control-plane restart is designed not to drop requests, at the cost of a
slower rollout. A new pod must stay Ready for three minutes before the old one
is retired, because the load balancer can take well over a minute to start
routing to a new pod even after its health check passes; the old pod then keeps
serving for 30 seconds while the load balancer drains it. `up.sh` checks the
endpoint only after the old pod is gone, and requires a steady minute of
successful responses.

Migrations run as a `wardby-migrate-<unix time>` Job before the Deployments
roll; if it fails, `up.sh` prints the `migrate` and `cloud-sql-proxy` container
logs (and, if those are empty or the Job timed out, the Job's and pod's
events), then stops.

### Upgrading an existing deployment

To upgrade, check out the new release and re-run `deploy/gke/up.sh`. No
manual database step is needed: `up.sh` applies the migrations, then the
database grants (`deploy/gke/bootstrap-database-iam.sh`, which applies
`deploy/gke/database-grants.sql`), and only then rolls out the new pods. A
release that adds a table, a column, or a workload that needs a new grant
therefore never runs without it.

- **If the migrations fail**, `up.sh` stops before the grants and the
  rollout; the running version is untouched.
- **If the grants fail**, `up.sh` stops before the rollout with a non-zero
  exit; the running version keeps serving. The migrations already applied
  are additive, so the running version tolerates them. Run
  `deploy/gke/bootstrap-database-iam.sh --check` to see the exact statement
  the database refused without changing anything, fix the cause, and re-run
  `up.sh`.
- **After the rollout**, `up.sh` checks that each new pod can read the
  database, and asks the database, as the coding proxy's own role, for every
  privilege `database-grants.sql` gives it
  (`deploy/gke/proxy-grant-checks.mjs`). A missing grant stops the deploy
  with a non-zero exit and the list of what's missing, rather than letting
  the proxy fail registry requests with "permission denied".

Never run two `up.sh` deploys against the same project at once: both would
run migrations, set and reset the database owner's password, and roll out
over each other. Nothing locks against it, so wait for one to finish.

You run `bootstrap-database-iam.sh` by hand only on a brand-new project,
between `terraform apply` and the first `up.sh` (see
[Database login](#database-login)), or as `--check` for a dry run.

### Durable executor

The control plane runs native runs on the durable executor (`EXECUTOR=dbos`):
each LLM turn and tool call is checkpointed in Postgres, in schema `dbos`. If
the control-plane pod is preempted, evicted or rescheduled, its replacement
picks each interrupted run up from its last completed step once the run's
heartbeat times out (about a minute after the replacement is running). Only
the step that was in flight runs again. Coding runs are Kubernetes Jobs and are unaffected.

- **Schema.** The migration Job creates and migrates `dbos` as the migrator
  (`npm run dbos:migrate`) after the Prisma migrations, so it always runs
  before the control plane starts. The control plane's role only reads and
  writes it: `database-grants.sql` grants `wardby_app` `USAGE` on the schema,
  `SELECT`/`INSERT`/`UPDATE`/`DELETE` on its tables, and the same through the
  owner's default privileges for tables a later DBOS version adds.
- **Executor id.** `DBOS_EXECUTOR_ID` is left unset, so every process gets a
  random one. A replacement pod does not need the old pod's id: the
  reconciler adopts any interrupted run, whichever process started it. This is
  also what makes the overlapping rolling update safe.
- **Version.** `up.sh` sets `DBOS__APPVERSION` to the runtime image digest. A
  run resumes only under the version that started it: across a pod move, or an
  `up.sh` re-run whose source did not change, runs continue. When you deploy
  new code, the old pod first **drains**: after its 30-second `preStop` it
  stops the scheduler and waits for the runs it is executing to finish, up to
  `SHUTDOWN_DRAIN_SECONDS` (540 in the GKE manifest), while the new pod
  serves traffic. Open HTTP connections, such as a connected MCP client's
  stream, get 10 seconds to finish and are then closed; clients reconnect to
  the new pod.
  An idle pod exits at once. A native run that is waiting in a `delegate_to_*`
  call on a coding sub-agent or a sandbox-mode native sub-agent is taken over
  by the new version: it continues when the sub-agent finishes, without
  repeating the turns it already took. A run that was mid-turn, waiting on
  another tool, or waiting on a control-plane native sub-agent is marked
  `lost` rather than taken over, as is a taken-over run whose recorded steps
  no longer match the new code, and a run still going after the drain limit.
  The sub-agent runs a lost run started are stopped (reason
  `parent run lost`). If an `@`-mention started a lost run, its status comment
  on GitHub says the request was interrupted and should be repeated. The
  manifest's `terminationGracePeriodSeconds` (600) must stay above the drain
  limit plus the `preStop` delay. Autopilot does not allow more than 600: a
  larger value is lowered to 600, so to change the budget, lower
  `SHUTDOWN_DRAIN_SECONDS` rather than raising the grace period.
- **Data at rest and retention.** `dbos.operation_outputs` holds every step's
  output — prompts, model responses and full tool results — with no retention
  limit. Pruning finished workflows is the operator's job; see
  [Durable executor](security-deployment.md#durable-executor) for what is
  stored and how to prune it with `DBOS.deleteWorkflow`.

**Enabling it on an existing deployment.** Re-run `deploy/gke/up.sh`: it
applies the durable executor's grants before the rollout (see
[Upgrading an existing deployment](#upgrading-an-existing-deployment)).

**Switching back** to the in-process executor: set `EXECUTOR` to `in-process`
in `deploy/kind-coding/manifests/overlays/gke-autopilot/control-plane.yaml`
and re-run `up.sh`. Runs in flight at that moment end `lost`.

### Pod priority and headroom

The GKE overlay defines three PriorityClasses so that, when a node runs short,
the scheduler evicts the cheapest pods first instead of an arbitrary one:

| Class                  | Value   | Used by                                  | Preempts others |
| ---------------------- | ------- | ---------------------------------------- | --------------- |
| `wardby-control-plane` | 1000000 | control plane and coding proxy           | yes             |
| `wardby-coding-run`    | 1000    | coding-run pods and the preflight canary | no              |
| `wardby-headroom`      | -10     | the `wardby-headroom` placeholder        | no              |

Coding runs get their class through `KUBERNETES_RUN_PRIORITY_CLASS` on the
control plane. GKE's own `system-*` classes still outrank all three: priority
decides who is evicted first, not whether anything can be.

`wardby-headroom` is a one-replica Deployment of the `pause` image that
reserves spare capacity, preferably on the control plane's node. A
higher-priority pod that cannot fit takes that capacity by evicting the
placeholder rather than a Wardby pod, and Autopilot then provisions a node for
the placeholder. Autopilot bills for its requests (250m CPU and 512 MiB of
memory), and it counts against the `wardby-coding` ResourceQuota. To disable
it, set `replicas: 0` in
`deploy/kind-coding/manifests/overlays/gke-autopilot/priority.yaml` and re-run
`up.sh`; raise its requests to reserve more.

A PriorityClass's value and preemption policy cannot be changed in place:
delete the class and re-run `up.sh` to change them.

### Native sandbox

Native sandbox requires Wardby 0.6.0 or later.

`up.sh` deploys everything the [native sandbox](native-sandbox.md) needs on
this cluster. It builds and pushes the `native-worker` image, checks it (Node is
present; `curl`, `wget`, `nc` and `ssh` are not), and pins it by digest as
`NATIVE_SANDBOX_WORKER_IMAGE`. It syncs the gateway's ExternalSecret, rolls out
`wardby-native-gateway`, waits for it, and checks its database round trip. The
control plane is configured with `NATIVE_SANDBOX_LAUNCHER=kubernetes`,
`NATIVE_SANDBOX_CPUS=0.5`, `NATIVE_SANDBOX_MEMORY_MB=512`,
`NATIVE_SANDBOX_MAX_CONCURRENT=4`, `NATIVE_SANDBOX_READY_TIMEOUT_MS=600000`
(a cold gVisor node takes about two minutes), and
`NATIVE_SANDBOX_ENFORCEMENT_TIMEOUT_MS=60000`. Worker pods use the gVisor runtime
class, `KUBERNETES_PLATFORM=gke-autopilot`, and the run priority class.

- **Database login.** The gateway has its own database login. `up.sh`
  applies its `wardby_app` membership before the rollout, so adding its
  identity to an existing deployment needs no manual step; see
  [Upgrading an existing deployment](#upgrading-an-existing-deployment).
- **Enable per agent.** Nothing runs in the sandbox until you opt an agent in:
  set its `nativeExecutionMode` to `sandbox` with the `update_agent` MCP tool
  (native agents only).
- **Capacity.** At most `NATIVE_SANDBOX_MAX_CONCURRENT` sandbox runs are active
  at once; a start past that fails with `native_sandbox_capacity` rather than
  queuing. The `wardby-coding` ResourceQuota (26 pods, 11 CPU, 20Gi memory)
  already covers the gateway's two replicas and that many 500m / 512Mi worker
  pods. Raise the quota together with `NATIVE_SANDBOX_MAX_CONCURRENT` or
  `CODING_MAX_CONCURRENT`.
- **Warm pool.** To keep idle, already-isolated workers ready so runs skip pod
  scheduling and the isolation probe, set `NATIVE_SANDBOX_WARM_POOL_SIZE` (0 to
  50, default 0) in the control-plane manifest and raise the `wardby-coding`
  ResourceQuota by that many 500m / 512Mi pods. Each idle worker is billed
  continuously. See [Warm pool](native-sandbox.md#warm-pool).
- **Check isolation.** `npm run test:native-cluster` runs launcher-only
  isolation checks against the deployed gateway; set `NATIVE_TEST_WORKER_IMAGE`
  to the worker digest and `NATIVE_TEST_FORBIDDEN` to the database's private
  `host:port` (for example `10.0.0.5:3307`).
- **Roll back.** Set an agent back to `control-plane` with `update_agent`; this
  affects only new runs, and runs already started in sandbox mode finish there.
  To undo a bad gateway release, run
  `kubectl -n wardby-coding rollout undo deploy/wardby-native-gateway`.

### Low-power mode

Low-power mode requires Wardby 0.6.0 or later.

Low-power mode cuts the idle cost of a deployment that runs agents only now and
then. The coding proxy and the native gateway scale to zero replicas when
nothing needs them, and wake on demand; the headroom placeholder is turned off;
and the control plane runs 1 copy, scaling to 2 under load. The database and
edge are unchanged.

Turn it on by deploying with the flag:

```sh
WARDBY_HOSTNAME=wardby.example.com WARDBY_LOW_POWER=1 deploy/gke/up.sh
```

To turn it off, re-run `up.sh` without the flag. That removes the autoscaler
(HorizontalPodAutoscaler `wardby-control-plane`) and the Role and RoleBinding
`wardby-power`, and restores the normal sizes: proxy 1, gateway 2, headroom 1,
control plane 1.

| Variable                 | Where it is set                    | Values                          | Meaning                                                                                                                                                  |
| ------------------------ | ---------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WARDBY_LOW_POWER`       | `up.sh` environment; control plane | unset, `0` (off) or `1` (on)    | Anything else fails `up.sh` and stops the control plane at start-up. Needs `JOB_LAUNCHER=kubernetes`, else it logs `low_power_ignored` and does nothing. |
| `LOW_POWER_IDLE_MINUTES` | Control-plane Deployment           | integer 5 to 1440, default `30` | How long a target must be unused before it sleeps. Read only when `WARDBY_LOW_POWER=1`.                                                                  |

**Sleeping.** Every minute the scheduler leader scales the coding proxy
(`wardby-coding-proxy`) to 0 when no coding run is pending or running and none
finished within the idle window. It scales the native gateway
(`wardby-native-gateway`) to 0 when no sandbox native run and no coding run with
MCP tools is pending, running or recently finished, and the gateway has no
active session. Either target sleeps
only once at least one idle window has passed since it was last woken (recorded
in its `wardby.io/power-woke-at` annotation) and since the control plane
started, whichever is later. The condition is checked again immediately before
scaling. The control plane
logs `power: proxy slept (idle 30m)`.

**Waking.** Starting a coding run scales the proxy to 1 and waits for a ready
endpoint. Starting a sandbox run does the same for the gateway, and so does starting a
coding run with MCP tools, whose MCP calls go through the gateway (0.9.0 and later): it wakes the
proxy and gateway at once and fails before launch with
[`coding_failure_mcp_gateway_unavailable`](../help/errors/coding-mcp-gateway-unavailable.md)
if the gateway does not wake. The wait is at
least 5 minutes, because a cold Autopilot node can add 1 to 2 minutes of
start-up; a `KUBERNETES_READY_TIMEOUT_MS` (the proxy, and the gateway wake of a coding run) or
`NATIVE_SANDBOX_READY_TIMEOUT_MS` (the gateway wake of a sandbox run) above 5 minutes, set on the
control-plane Deployment, raises it to that value. The first coding run after a
control-plane restart also runs the cluster preflight canary, because start-up
preflight is deferred while the proxy sleeps (`kubernetes_preflight_deferred`).

**Export renderer.** With `WARDBY_RENDERER=true` (the optional PNG/PDF export
renderer, see [its section](../deploy/gke/README.md#pngpdf-export-renderer-optional))
the renderer `wardby-renderer` is a third target. It sleeps when no export was
requested in the idle window, and the first export after that waits up to 5
minutes for it to wake; if it cannot, that export fails as
`export_renderer_unavailable`. `power_sleep` accepts `target: "renderer"`.

**Deploys.** Every `up.sh` run marks the proxy, gateway and renderer as just woken before
it applies the manifests, which bring them back up. That includes a run that
turns low-power mode off: the control plane being replaced still runs in
low-power mode until its rollout ends, and the mark stops it scaling them back
down. With the mode on they stay up through the deploy (its database checks
need them) and sleep one idle window later if nothing uses them.

**Failed replicas.** Without the headroom placeholder, a rollout is more likely
to hit Autopilot's admission race: the node rejects a new pod with `OutOfcpu`
and the Deployment starts a replacement. The rejected pod stays behind as a
Failed pod. After the rollouts, `up.sh` deletes Failed pods of the control
plane, coding proxy and native gateway (never coding-run or sandbox pods), and
the Viewer shows any such leftover as an old replica rather than a failure.

**Sleeping now.** To skip the idle window (for example right after a test), an
admin calls the MCP tool `power_sleep`, optionally with `target` set to `proxy`,
`gateway` or `renderer` (default: every deployed target). It scales the target to 0 at once, but never stops
a run: a target with a pending or running run (for the gateway, a sandbox run
or a coding run with MCP tools), or for the gateway an active gateway session,
is left up and its run ids are returned under `blocked`.
Recently finished runs do not block it. The next run wakes the target as usual.
`power_status` shows each target's replicas, readiness, last wake time and
blocking run ids. Both tools need the `power:manage` scope, which only the
`admin` role grants; with the mode off, `power_sleep` fails with
`409 low_power_disabled` and `power_status` returns `{ "enabled": false }`.
Each `power_sleep` is logged as `event: "power.sleep"` with the caller's
principal.

**Control-plane autoscaling.** The control plane scales between 1 and 2 copies
on CPU (20% target, scale-down after 10 minutes). A run executes on
the copy that started it, so scheduled runs stay on the scheduler leader, while
runs started by a webhook or over MCP spread across copies. While the mode is on
the autoscaler owns the replica count, so do not set it by hand.

**Trade-offs.**

- Headroom is off, so the control plane has less protection against being
  preempted when the cluster is short of capacity (see
  [Pod priority and headroom](#pod-priority-and-headroom)).
- The gateway runs 1 replica instead of 2 while awake, so there is no
  redundancy.
- `NATIVE_SANDBOX_WARM_POOL_SIZE` must be 0; the control plane refuses to start
  otherwise, because a warm pool needs the gateway running.
- The gateway must be in the same namespace as `KUBERNETES_NAMESPACE`.
- The control plane needs the `wardby-power` Role: `get` and `patch` on the
  proxy and gateway Deployments, and `get` on their Endpoints (to tell when a
  woken target is ready). If any of it is missing, start-up warns
  `low_power_scale_forbidden: missing ...` naming each permission, and waking,
  `power_status` and `power_sleep` fail with that error; re-run `up.sh` with
  the flag.

**Cost.** Autopilot bills Pod requests while a Pod exists. The table uses
us-central1 list prices of $0.0445 per vCPU-hour and $0.0049225 per GiB-hour and
730 hours a month; substitute your region's current rates. Requests include the
Cloud SQL sidecar.

| Workload                     | Requests per replica  | Per hour | Per month, always on | In low-power mode                       |
| ---------------------------- | --------------------- | -------- | -------------------- | --------------------------------------- |
| Control plane                | 1.1 vCPU / 2.125 GiB  | $0.0594  | $43.37               | 1 copy always; $0.0594/h per extra copy |
| Coding proxy                 | 1.1 vCPU / 3.125 GiB  | $0.0643  | $46.96               | $0.0643/h only while awake              |
| Native gateway (per replica) | 0.35 vCPU / 0.625 GiB | $0.0187  | $13.62 (x2 = $27.23) | 1 replica, $0.0187/h only while awake   |
| Headroom placeholder         | 0.25 vCPU / 0.5 GiB   | $0.0136  | $9.92                | $0                                      |

With the mode off, those four workloads cost about $127.48 a month at these
rates. In low-power mode the control plane is still always on, and a fully
awake moment costs about $0.142 an hour for one control-plane copy, the proxy
and one gateway replica. Your total depends on how many hours the proxy and
gateway stay awake. Cloud SQL, the static address, load balancer, Cloud Armor
and any other always-on component are unchanged.

For error codes and log lines, see the
[low-power mode help article](../help/low-power-mode.md).

### Coding-run services

A coding run whose agent allows [services](coding-services.md) waits for each
service's sidecar to become ready before its pod starts the coding agent, up
to `KUBERNETES_READY_TIMEOUT_MS` (default 120000, i.e. 120 seconds) on the
control plane. Pulling a service's image adds to that wait, so the first run
that schedules onto a fresh node — one that has never pulled the image before
— can need more of the bound than a run on a node that already has it
cached. Raise `KUBERNETES_READY_TIMEOUT_MS` if you see runs fail
`service_unready` only on new nodes.

### Run dependency cache

Off by default. To keep npm `node_modules` snapshots for coding runs
(see [Dependency cache](coding-packages.md#dependency-cache)), set
`dependency_cache_enabled = true` and a unique `dependency_cache_bucket_name` in
`terraform.tfvars`, and deploy with `WARDBY_DEPENDENCY_CACHE=true
deploy/gke/up.sh` (it grants the coding proxy's role the `DependencySnapshot`
and `DependencyUploadClaim` tables, and SELECT on `SubstrateRun`, before the rollout; see
[Upgrading an existing deployment](#upgrading-an-existing-deployment)). Keep
`dependency_cache_max_age_days` equal to the proxy's
`WARDBY_DEPENDENCY_CACHE_MAX_AGE_DAYS` (default 14). Details:
[`deploy/gke/README.md`](../deploy/gke/README.md#run-dependency-cache).

### Session transcripts

Off by default. To keep the transcripts of Claude Code agents with
`sessionResume` on (see
[Resume a run locally](coding-agent-setup.md#resume-a-run-locally)), set
`session_transcripts_enabled = true` and a unique
`session_transcripts_bucket_name` in `terraform.tfvars`, and deploy with
`WARDBY_SESSION_TRANSCRIPTS=true deploy/gke/up.sh`. The bucket is separate from
the dependency cache bucket and only the control plane can use it; its
lifecycle rule and the control plane's `RUN_TRANSCRIPT_RETENTION_DAYS` both
come from `session_transcripts_retention_days` (default 30). Details:
[`deploy/gke/README.md`](../deploy/gke/README.md#session-transcripts).

### Roll back

Images are pinned by digest, so undoing a rollout restores exactly what ran
before. `up.sh` prints the previous digests at the end of every deploy.

```sh
kubectl -n wardby-coding rollout undo deploy/wardby-control-plane
kubectl -n wardby-coding rollout undo deploy/wardby-coding-proxy
kubectl -n wardby-coding rollout undo deploy/wardby-native-gateway
```

`rollout undo` restores only the Deployments' images and pod templates. It
does not touch the database grants or any NetworkPolicy: a change to the
database egress rules themselves is not undone by `rollout undo`.

Database migrations only go forward: a rollback does not undo a schema change.
That is safe while every migration is additive (new tables, nullable columns,
indexes), which is the rule for this repository. Secrets are not part of a
rollout either; they come from Secret Manager whichever version is running.

Useful diagnostics:

```sh
kubectl -n wardby-coding get events --sort-by=.lastTimestamp
kubectl -n wardby-coding logs deploy/wardby-control-plane -c control-plane
kubectl -n wardby-coding logs deploy/wardby-coding-proxy
terraform -chdir=deploy/gke plan
```

### Rotate a secret

Add a version in Secret Manager, force both ExternalSecrets to sync and wait
for them, then restart both Deployments. The names below assume the default
`name_prefix` of `wardby`; substitute yours if you changed it.

```sh
printf '%s' "$NEW_VALUE" | gcloud secrets versions add wardby-openai-api-key --project=YOUR_PROJECT_ID --data-file=-
KUBE_CONTEXT="$(kubectl config current-context)" NAMESPACE=wardby-coding bash -c 'source deploy/gke/lib-secrets.sh && wait_external_secrets_synced 120s wardby-coding-proxy-env wardby-control-plane-env' && \
kubectl -n wardby-coding rollout restart deploy/wardby-coding-proxy deploy/wardby-control-plane
```

For a Jira setting, add the version to its `wardby-jira-*` secret, wait on
`wardby-jira-env` instead, and restart only `deploy/wardby-control-plane`.
Rotate the token and its `jira-api-token-expires-at` together. The Slack bot
token works the same way: add the version to `wardby-slack-bot-token`, wait on
`wardby-slack-env`, and restart only `deploy/wardby-control-plane`. So does the
Slack client secret, in `wardby-slack-client-secret`.

Pods read their environment only at start, hence the restart. The LLM API
keys and the database URL are read by both Deployments; the other secrets only
by the control plane. Do **not** rotate `SECRET_APP_KEY` this way: it encrypts
credentials already stored in the database, and a new key leaves them
unreadable.

See [Observability](observability.md) for Prometheus, Grafana, and cloud metric
collection options.

## 9. Teardown

The cluster, Cloud SQL and the Secret Manager secrets use deletion protection. Disable all three flags and
apply that change before destroying:

```hcl
deletion_protection         = false
cluster_deletion_protection = false
secrets_deletion_protection = false
```

```sh
terraform -chdir=deploy/gke apply
terraform -chdir=deploy/gke destroy
```

The static address, Certificate Manager resources, DNS records, and Cloud Armor
policy were created outside Terraform and must be removed separately after the
Gateway is gone. Review the project for retained Artifact Registry images and
remote Terraform state before deleting the project.
