import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as CfWorkers from "@distilled.cloud/cloudflare/workers";
import * as ZeroTrust from "@distilled.cloud/cloudflare/zero-trust";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { makeWorkerAssets } from "./alchemy.assets.ts";
import {
  makeDataEnv,
  makeMcpGatewayEnv,
  makeMcpPersonalEnv,
  makeMcpGrowthEnv,
  optionalVar,
} from "./alchemy.env.ts";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import { CLORO_SCHEDULED_CONCURRENCY } from "../../src/server/lib/cloro/queueLimits.ts";
import {
  AUDIT_SECRET_NAMES,
  inheritedSecretBindings,
  MAIN_SECRET_NAMES,
  manageExistingSelfHostAccess,
  readSelfHostSecretPreservation,
  verifyLatestSecretSources,
} from "./alchemy.selfhost.ts";
import {
  emailAccessGate,
  HOSTED_PROD_STAGE,
  readWorkersSubdomain,
  resolveAuthUrl,
  requireAllowedEmails,
  workerName,
} from "./alchemy.access.ts";

// Preview hostnames are `open-seo-<stage>.<WORKERS_SUBDOMAIN>` — the naming
// lives in alchemy.access.ts, shared with the Access wildcard the security
// boundary depends on.

// Alchemy v2 stack for SaaS deployments — previews, prod, and Cloudflare
// self-hosting. Stage semantics, security model, and credentials are
// documented once in docs/maintainers/preview-deployments.md.
//
// - Any stage except "hosted-prod": fresh stage-suffixed resources. Previews
//   deploy via `pnpm deploy:preview --stage <name>`; self-hosters via
//   `pnpm deploy:selfhost` (stage "selfhost", no flag to pass).
// - Stage "hosted-prod": names the EXISTING openseo.so production resources
//   so `--adopt` imports them. Deployed only by the manual GitHub workflow
//   (.github/workflows/deploy-production.yml), which supplies secrets from
//   the GitHub `production` environment.
//
// Local dev and Docker self-host do NOT use this stack (wrangler.jsonc +
// @cloudflare/vite-plugin). This stack deploys the PREBUILT `vite build`
// output — Alchemy never runs Vite.

// The worker's runtime contract — compatibility date/flags, crons,
// observability, placement, DO/workflow classes — has one source of truth:
// wrangler.jsonc (what local dev and Docker self-host already run). Only
// stage-dependent values (names, domains, env, and prod's placement override)
// live in this file.
// unstable_readConfig ships types too loose to lint; validate what we consume.
const wrangler = z
  .object({
    compatibility_date: z.string(),
    compatibility_flags: z.array(z.string()),
    triggers: z.object({ crons: z.array(z.string()) }),
    observability: z
      .object({
        enabled: z.boolean().optional(),
        traces: z.object({ enabled: z.boolean().optional() }).optional(),
      })
      .optional(),
    placement: z.object({ mode: z.enum(["off", "smart"]) }).optional(),
    durable_objects: z.object({
      bindings: z.array(z.object({ name: z.string(), class_name: z.string() })),
    }),
    workflows: z.array(
      z.object({
        binding: z.string(),
        name: z.string(),
        class_name: z.string(),
        // Set when the workflow class lives in the open-seo-audit aux
        // worker; alchemy substitutes the stage-suffixed worker name below.
        script_name: z.string().optional(),
      }),
    ),
  })
  .parse(unstable_readConfig({ config: "wrangler.jsonc" }));

// Physical names of the wrangler-era production resources (see git history of
// wrangler.jsonc). Adoption matches on these exact names/titles.
const PROD_NAMES = {
  d1: "open-seo",
  r2: "open-seo",
  kv: "every-super-seo",
  oauthKv: "OAUTH_KV",
} as const;

const makeResources = (stage: string, usesD1: boolean) => {
  const prod = stage === HOSTED_PROD_STAGE;
  // Prod adopts the LIVE resources; retain makes `alchemy destroy --stage
  // hosted-prod` (or an orphaning refactor) forget state instead of deleting
  // them.
  // The manually managed self-host stack is also an adopted deployment: its
  // existing data and service resources must survive an upstream refactor.
  const keep = Alchemy.RemovalPolicy.retain(prod || stage === "selfhost");
  return {
    // Postgres deploys never touch D1: no database, binding, or SQLite
    // migrations. Dropping it forgets (never deletes) the retained prod D1.
    ...(usesD1
      ? {
          DB: Cloudflare.D1.Database("DB", {
            name: prod ? PROD_NAMES.d1 : `open-seo-db-${stage}`,
            // drizzle-generated SQL migrations; tracked in the same
            // wrangler-compatible table prod already uses.
            migrationsDir: "drizzle/sqlite",
            migrationsTable: "d1_migrations",
          }).pipe(keep),
        }
      : {}),
    R2: Cloudflare.R2.Bucket("R2", {
      name: prod ? PROD_NAMES.r2 : `open-seo-r2-${stage}`,
      // Expire cached DataForSEO responses. Prod's lifecycle rules are
      // dashboard-managed; its props stay omitted so alchemy leaves them be.
      ...(prod
        ? {}
        : {
            lifecycleRules: [
              {
                id: "dataforseo-cache-expiry",
                prefix: "dataforseo-cache/",
                deleteObjectsTransition: {
                  condition: { type: "Age", maxAge: 7 * 24 * 60 * 60 },
                },
              },
            ],
          }),
    }).pipe(keep),
    KV: Cloudflare.KV.Namespace("KV", {
      title: prod ? PROD_NAMES.kv : `open-seo-kv-${stage}`,
    }).pipe(keep),
    OAUTH_KV: Cloudflare.KV.Namespace("OAUTH_KV", {
      title: prod ? PROD_NAMES.oauthKv : `open-seo-oauth-kv-${stage}`,
    }).pipe(keep),
  };
};

// Prod-only: the existing Hyperdrive config bound by ID. A managed
// Hyperdrive.Connection would need the origin password on every deploy, so
// the config (caching OFF, origin connection limit 30) is managed in the
// Cloudflare dashboard instead.
const hyperdriveBinding = (hyperdriveId: string) => ({
  bindings: [
    { type: "hyperdrive" as const, name: "HYPERDRIVE", id: hyperdriveId },
  ],
});

const accessScopeHint =
  " (if this is a permissions error, re-run `pnpm alchemy login --configure`, answer yes to “Customize OAuth scopes?”, and select access:write alongside the defaults)";

/**
 * Self-host auth (AUTH_MODE=cloudflare_access): derive the Access values
 * instead of making the user copy them out of the dashboard. TEAM_DOMAIN is
 * the account's Zero Trust team domain (one API read; the team is created —
 * named after the workers.dev subdomain — if the account has none);
 * POLICY_AUD is the audience tag of an alchemy-provisioned Access
 * application whose allow-policy comes from ACCESS_ALLOWED_EMAILS. Explicit
 * env values always win, so a hand-managed Access application keeps
 * working — set both TEAM_DOMAIN and POLICY_AUD and nothing here provisions.
 */
const resolveSelfHostAccess = (
  stage: string,
  provision: boolean,
  workersSubdomain: string,
) =>
  Effect.gen(function* () {
    let teamDomain = yield* optionalVar("TEAM_DOMAIN");
    let policyAud: Alchemy.Input<string> = yield* optionalVar("POLICY_AUD");
    if (!provision || (teamDomain && policyAud)) {
      return { teamDomain, policyAud };
    }
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;

    // The workers.dev subdomain names both the Access application's hostname
    // (which must exist before the Worker resource does) and an auto-created
    // Zero Trust team; it is deterministic from the account.
    let subdomain = workersSubdomain;
    if (!subdomain) {
      const observed = yield* CfWorkers.getSubdomain({ accountId }).pipe(
        Effect.catch((error) =>
          Effect.die(
            new Error(
              `Could not read the workers.dev subdomain: ${String(error)}${accessScopeHint}`,
            ),
          ),
        ),
      );
      subdomain = `${observed.subdomain}.workers.dev`;
    }

    if (!teamDomain) {
      const organization = yield* ZeroTrust.listOrganizationsForAccount({
        accountId,
      }).pipe(
        Effect.catchTag("OrganizationNotFound", () => Effect.succeed(null)),
        Effect.catch((error) =>
          Effect.die(
            new Error(
              `Could not read the Zero Trust organization: ${String(error)}${accessScopeHint}`,
            ),
          ),
        ),
      );
      if (organization?.authDomain) {
        teamDomain = `https://${organization.authDomain}`;
      } else {
        // Fresh account with no Zero Trust team: create one, named after the
        // workers.dev subdomain — both are globally unique account handles.
        const teamName = subdomain.replace(/\.workers\.dev$/, "");
        yield* ZeroTrust.createOrganizationForAccount({
          accountId,
          name: teamName,
          authDomain: `${teamName}.cloudflareaccess.com`,
        }).pipe(
          Effect.catch((error) =>
            Effect.die(
              new Error(
                `Could not create the Zero Trust team "${teamName}": ${String(error)}${accessScopeHint}. You can also create one by hand — open https://one.dash.cloudflare.com once to pick a team name (free plan is fine), then redeploy.`,
              ),
            ),
          ),
        );
        yield* Console.log(
          `Created the Zero Trust team "${teamName}" (${teamName}.cloudflareaccess.com) — its login page is where Cloudflare Access sends users to sign in.`,
        );
        teamDomain = `https://${teamName}.cloudflareaccess.com`;
      }
    }

    if (!policyAud) {
      const allowedEmails = yield* requireAllowedEmails(
        "Set ACCESS_ALLOWED_EMAILS to the comma-separated emails allowed through Cloudflare Access — or set TEAM_DOMAIN and POLICY_AUD to manage the Access application yourself.",
      );
      const application = yield* emailAccessGate({
        policyId: "SelfHostAllowUsers",
        applicationId: "SelfHostAccess",
        policyName: `open-seo ${stage} self-host users`,
        applicationName: `open-seo ${stage}`,
        domain: `${workerName(stage)}.${subdomain}`,
        emails: allowedEmails,
      });
      policyAud = application.aud;
    }

    return { teamDomain, policyAud };
  });

export default Alchemy.Stack(
  "open-seo",
  {
    providers: Cloudflare.providers(),
    // Durable state in the Cloudflare state store (an `alchemy-state-store`
    // Worker on this account; one-time `pnpm alchemy cloudflare bootstrap`).
    // CI fetches its auth token from the account Secrets Store each run.
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const secretPreservation =
      stage === "selfhost"
        ? yield* readSelfHostSecretPreservation
        : { enabled: false as const };
    yield* verifyLatestSecretSources(secretPreservation);
    const dataEnv = makeDataEnv(stage, secretPreservation.enabled);
    const prod = stage === HOSTED_PROD_STAGE;
    // Fail closed: an unset AUTH_MODE gets the Access-gated mode (matching the
    // app's own default in src/lib/auth-mode.ts), never public hosted signup.
    // hosted/local_noauth must be set explicitly.
    const authMode = yield* Config.string("AUTH_MODE").pipe(
      Config.withDefault("cloudflare_access"),
    );
    const databaseProvider = yield* optionalVar("DATABASE_PROVIDER");
    const hyperdriveId = prod ? yield* Config.string("HYPERDRIVE_ID") : "";
    if (prod && (authMode !== "hosted" || databaseProvider !== "postgres")) {
      return yield* Effect.die(
        new Error(
          "hosted-prod requires AUTH_MODE=hosted and DATABASE_PROVIDER=postgres.",
        ),
      );
    }
    const workersSubdomain = yield* readWorkersSubdomain({ required: false });

    const authUrl = yield* resolveAuthUrl(stage, authMode, workersSubdomain);

    const access =
      stage === "selfhost"
        ? yield* manageExistingSelfHostAccess(stage)
        : yield* resolveSelfHostAccess(
            stage,
            authMode === "cloudflare_access" && !prod,
            workersSubdomain,
          );

    // Created once and bound into BOTH workers — they share the same
    // D1/KV/R2 (and prod Hyperdrive). OAUTH_KV stays app-worker-only.
    const resources = makeResources(stage, databaseProvider !== "postgres");

    // Aux worker: the site-audit engine (src/audit-worker.ts) — the
    // SiteAuditWorkflow orchestrator and the per-audit AuditScratchpad DO.
    // Its memory spikes (multi-MB Lighthouse payloads, in-flight HTML
    // batches) OOMed the app worker's near-limit baseline heap. Deployed
    // BEFORE the app worker so the app's cross-script workflow/DO bindings
    // always have a target. Takes no direct traffic (url off).
    const auditWorker = yield* Cloudflare.Worker("open-seo-audit", {
      name: `${workerName(stage)}-audit`,
      main: "./dist/open_seo_audit/index.js",
      bundle: false,
      url: false,
      compatibility: {
        date: wrangler.compatibility_date,
        flags: wrangler.compatibility_flags,
      },
      // Audit workflow steps parse and persist batches of HTML — the same
      // CPU allowance the app worker used to carry for them. Configurable
      // CPU limits are a paid-plan feature; self-host deploys
      // (cloudflare_access) may run on the free plan, which rejects them.
      ...(authMode === "cloudflare_access"
        ? {}
        : { limits: { cpuMs: 300_000 } }),
      observability: {
        enabled: wrangler.observability?.enabled ?? true,
        traces: { enabled: wrangler.observability?.traces?.enabled ?? false },
      },
      env: {
        ...(resources.DB ? { DB: resources.DB } : {}),
        KV: resources.KV,
        R2: resources.R2,
        // Deliberately NOT ...dataEnv: this worker crawls and parses
        // attacker-influenced HTML, so it gets only the secrets its code
        // path reads — DataForSEO (Lighthouse), Autumn (metering), PostHog
        // (capture), CRAWLER_ACCESS_SECRET (Shopify signatures),
        // WEB_BOT_AUTH_JWK (request signing). No auth/OAuth/Loops/Turnstile
        // secrets.
        BROWSER: Cloudflare.Browser(),
        CRAWLER_ACCESS_SECRET: dataEnv.CRAWLER_ACCESS_SECRET,
        WEB_BOT_AUTH_JWK: dataEnv.WEB_BOT_AUTH_JWK,
        CONTEXT_API_KEY: dataEnv.CONTEXT_API_KEY,
        ...(!secretPreservation.enabled
          ? { DATAFORSEO_API_KEY: dataEnv.DATAFORSEO_API_KEY }
          : {}),
        ...(!secretPreservation.enabled
          ? { AUTUMN_SECRET_KEY: dataEnv.AUTUMN_SECRET_KEY }
          : {}),
        POSTHOG_PUBLIC_KEY: dataEnv.POSTHOG_PUBLIC_KEY,
        POSTHOG_HOST: dataEnv.POSTHOG_HOST,
        AUTH_MODE: authMode,
        DATABASE_PROVIDER: databaseProvider || "d1",
        // This worker is the code home of the scratchpad DO and the
        // site-audit workflow; the app worker binds to both cross-script.
        AUDIT_SCRATCHPAD: Cloudflare.DurableObject("AUDIT_SCRATCHPAD", {
          className: "AuditScratchpad",
        }),
        // The name must stay in exact sync with wrangler.jsonc's
        // "site-audit-workflow" entry (and the app env mapping below): the
        // alchemy resource id IS this name, so a drift orphans the live
        // registration and deletes it instead of repointing it.
        SITE_AUDIT_WORKFLOW: Cloudflare.Workflow(
          prod ? "site-audit-workflow" : `site-audit-workflow-${stage}`,
          { className: "SiteAuditWorkflow" },
        ),
      },
    }).pipe(Alchemy.RemovalPolicy.retain(prod));

    if (secretPreservation.enabled) {
      yield* auditWorker.bind("selfhost-audit-secret-preservation", {
        bindings: inheritedSecretBindings(AUDIT_SECRET_NAMES),
      });
    }

    if (prod) {
      yield* auditWorker.bind("hyperdrive", hyperdriveBinding(hyperdriveId));
    }

    const queues: { SCHEDULED_CLORO?: Cloudflare.Queues.Queue } = prod
      ? {
          SCHEDULED_CLORO: yield* Cloudflare.Queues.Queue("scheduled-cloro", {
            name: "open-seo-scheduled-cloro",
          }).pipe(Alchemy.RemovalPolicy.retain(prod)),
        }
      : {};
    const app = yield* Cloudflare.Worker("open-seo", {
      name: workerName(stage),
      // Self-host retains the dashboard-added custom domain and its legacy
      // workers.dev URL. Other stages keep upstream's domain behavior.
      domain: prod
        ? ["app.openseo.so", "www.app.openseo.so"]
        : stage === "selfhost"
          ? ["seo.katot.dev"]
          : undefined,
      url: stage === "selfhost" ? true : undefined,
      // Prebuilt worker from `vite build` (@cloudflare/vite-plugin). The entry
      // exports the DO + WorkflowEntrypoint classes (re-exported by
      // src/server.ts), which `bundle: false` requires. Sibling chunks under
      // assets/ are uploaded as-is by the default module rules.
      main: "./dist/server/index.js",
      bundle: false,
      assets: makeWorkerAssets(stage),
      compatibility: {
        date: wrangler.compatibility_date,
        flags: wrangler.compatibility_flags,
      },
      // Site audits moved to the open-seo-audit worker, but RankCheckWorkflow
      // still parses SERP batches here — keep the CPU allowance until that
      // workflow's per-tick CPU is measured or it moves too. Configurable CPU
      // limits are a paid-plan feature, and self-host deploys
      // (cloudflare_access) may run on the free plan — which rejects them —
      // so those get the plan default instead.
      ...(authMode === "cloudflare_access"
        ? {}
        : { limits: { cpuMs: 300_000 } }),
      observability: {
        enabled: wrangler.observability?.enabled ?? true,
        traces: { enabled: wrangler.observability?.traces?.enabled ?? false },
      },
      // Hosted prod pins the fetch handler next to its Postgres primary
      // (PlanetScale, AWS us-east-1); each request makes several sequential
      // Hyperdrive round trips. Other stages run on D1 and keep
      // wrangler.jsonc's Smart Placement.
      placement: prod
        ? { mode: "targeted", region: "aws:us-east-1" }
        : wrangler.placement?.mode === "smart"
          ? { mode: "smart" }
          : undefined,
      // Scheduled rank checks — src/server.ts `scheduled` handler.
      crons: wrangler.triggers.crons,
      env: {
        ...resources,
        ...queues,
        ...dataEnv,
        AUTH_MODE: authMode,
        DATABASE_PROVIDER: databaseProvider || "d1",
        BETTER_AUTH_URL: authUrl,
        // The audit worker above always binds BROWSER; the app worker checks
        // this before it offers "Render JavaScript".
        AUDIT_BROWSER_RENDERING: "true",
        TEAM_DOMAIN: access.teamDomain,
        POLICY_AUD: access.policyAud,
        ...makeMcpGatewayEnv(stage),
        ...makeMcpPersonalEnv(stage),
        ...makeMcpGrowthEnv(stage),

        // Service binding to the audit worker's AuditEngine entrypoint (cancel +
        // GDPR erasure of scratchpad state; env key = binding name).
        AUDIT_ENGINE: auditWorker,

        // Per-user throttle for /mcp API-key auth (see
        // src/server/mcp/api-key-auth.ts). Only this stack declares the
        // binding — the wrangler.jsonc surfaces (local dev, Docker
        // self-host) skip limiting when it's absent.
        MCP_RATE_LIMIT: Cloudflare.RateLimit("MCP_RATE_LIMIT", {
          namespaceId: 1001,
          simple: { limit: 5000, period: 60 },
        }),

        // Throttle for password sign-in and the reset and verification
        // emails, per IP and per email address (see
        // src/server/auth/auth-rate-limit.ts). Generous enough that no real
        // person or shared office IP hits it.
        AUTH_RATE_LIMIT: Cloudflare.RateLimit("AUTH_RATE_LIMIT", {
          namespaceId: 1002,
          simple: { limit: 20, period: 60 },
        }),

        // Per-organization throttle on saving keywords (see
        // src/server/features/keywords/services/research/saved-keywords.ts).
        // One call per 50 keywords: 60 a minute is 3,000 keywords a minute.
        SAVE_KEYWORDS_RATE_LIMIT: Cloudflare.RateLimit(
          "SAVE_KEYWORDS_RATE_LIMIT",
          { namespaceId: 1003, simple: { limit: 60, period: 60 } },
        ),

        // Per-IP throttle on the reports browsers post about the report-only
        // Content-Security-Policy (see src/server/lib/csp.ts). A page that
        // trips the policy sends a handful at once.
        CSP_REPORT_RATE_LIMIT: Cloudflare.RateLimit("CSP_REPORT_RATE_LIMIT", {
          namespaceId: 1004,
          simple: { limit: 30, period: 60 },
        }),

        // Per-link throttle on embed links' widget calls (see
        // src/server/features/embeds/embedRoutes.ts). A page load makes a few;
        // this bounds the Search Console calls one public link can make.
        EMBED_RATE_LIMIT: Cloudflare.RateLimit("EMBED_RATE_LIMIT", {
          namespaceId: 1005,
          simple: { limit: 60, period: 60 },
        }),

        // Preserve the legacy transcript binding for erasure. The audit
        // scratchpad lives privately in the open-seo-audit worker.
        ...Object.fromEntries(
          wrangler.durable_objects.bindings.map((binding) => [
            binding.name,
            Cloudflare.DurableObject(binding.name, {
              className: binding.class_name,
            }),
          ]),
        ),

        // Cloudflare Workflows (upstream props-only form for prebuilt
        // workers). Workflow names are ACCOUNT-scoped: prod owns the
        // unsuffixed names; previews carry the stage suffix so concurrent
        // stages can't repoint each other's workflows (registration is a
        // PUT-as-upsert on the name). Entries carrying a script_name bind
        // cross-script to the audit worker's workflow instead of
        // registering a class of this worker.
        ...Object.fromEntries(
          wrangler.workflows.map((workflow) => [
            workflow.binding,
            Cloudflare.Workflow(
              prod ? workflow.name : `${workflow.name}-${stage}`,
              {
                className: workflow.class_name,
                scriptName: workflow.script_name
                  ? auditWorker.workerName
                  : undefined,
              },
            ),
          ]),
        ),
      },
    }).pipe(
      // Prod adopts the live worker serving app.openseo.so; never delete it
      // on destroy. (Workflow registrations aren't individually retainable —
      // they're created inside the worker provider — but re-registering them
      // is a lossless upsert, unlike deleting the data-bearing resources.)
      Alchemy.RemovalPolicy.retain(prod),
    );

    if (secretPreservation.enabled) {
      yield* app.bind("selfhost-main-secret-preservation", {
        bindings: inheritedSecretBindings(MAIN_SECRET_NAMES),
      });
    }

    if (prod) {
      yield* app.bind("hyperdrive", hyperdriveBinding(hyperdriveId));
    }
    if (queues.SCHEDULED_CLORO) {
      // One message occupies a consumer until its Cloro task is terminal.
      // Manual and scheduled rank checks share this pool with scheduled AI.
      yield* Cloudflare.Queues.Consumer("scheduled-cloro-consumer", {
        queueId: queues.SCHEDULED_CLORO.queueId,
        scriptName: app.workerName,
        settings: {
          batchSize: 1,
          maxConcurrency: CLORO_SCHEDULED_CONCURRENCY,
          maxRetries: 10,
          retryDelay: 60,
        },
      });
    }

    return { url: app.url.as<string>() };
  }),
);
