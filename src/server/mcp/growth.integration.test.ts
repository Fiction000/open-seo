/* eslint-disable max-lines -- exercises signed auth, HTTP MCP dispatch, and SQLite persistence */
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { readFileSync } from "node:fs";
import {
  beforeAll,
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/db/schema";
import type { handleGrowthAutomationMcpRequest } from "@/server/mcp/transport";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: vi.fn(async () => undefined),
  isHostedServerAuthMode: vi.fn(async () => false),
  usesBetterAuthServer: vi.fn(async () => false),
}));
vi.mock("@/server/mcp/instrumentation", () => ({
  instrumentMcpToolHandler: (
    _name: string,
    _schema: unknown,
    handler: unknown,
  ) => handler,
  instrumentMcpToolInput: (_name: string, inputSchema: unknown) => inputSchema,
}));
vi.mock("@/middleware/ensure-user/cloudflareAccess", () => ({
  resolveCloudflareAccessContext: vi.fn(),
}));
vi.mock("@/middleware/ensure-user/delegated", () => ({
  resolveLocalNoAuthContext: vi.fn(),
}));
const projectIds = [
  "123e4567-e89b-42d3-a456-426614174000",
  "123e4567-e89b-42d3-a456-426614174001",
] as const;
const env = {
  AUTH_MODE: "cloudflare_access",
  TEAM_DOMAIN: "https://growth-test.cloudflareaccess.com",
  MCP_GATEWAY_AUD: "shared-aud",
  MCP_GATEWAY_CLIENT_ID: "shared-client",
  MCP_PERSONAL_AUD: "personal-aud",
  MCP_PERSONAL_CLIENT_ID: "personal-client",
  MCP_GATEWAY_ORGANIZATION_ID: "shared-workspace",
  MCP_GROWTH_ENABLED: "true",
  MCP_GROWTH_AUD: "growth-aud",
  MCP_GROWTH_CLIENT_ID: "cf-access-client-9812",
  MCP_GROWTH_ORGANIZATION_ID: "shared-workspace",
  MCP_GROWTH_PROJECT_IDS: JSON.stringify(projectIds),
};
const ctx: ExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
};
let client: Client;
let privateKey: CryptoKey;
let publicJwk: JsonWebKey;
let transport: typeof handleGrowthAutomationMcpRequest;

beforeAll(async () => {
  client = createClient({ url: "file::memory:" });
  const testDb = drizzle(client, { schema });
  vi.doMock("@/db", () => ({ db: testDb }));
  vi.doMock("@/db/d1/client", () => ({ d1Db: testDb }));
  vi.doMock("@/db/pg/client", () => ({ pgDb: null }));
  const contextMigration = readFileSync(
    "drizzle/sqlite/0042_project_memory.sql",
    "utf8",
  )
    .split("--> statement-breakpoint")
    .filter((sql) => !sql.includes("DROP TABLE"))
    .join("\n");
  await client.executeMultiple(`PRAGMA foreign_keys=ON;
    CREATE TABLE organization (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, logo TEXT, created_at INTEGER NOT NULL, metadata TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, brand_name TEXT, domain TEXT, location_code INTEGER NOT NULL DEFAULT 2840, language_code TEXT NOT NULL DEFAULT 'en', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, archived_at TEXT, ai_research_keywords TEXT, indexnow_key TEXT, analytics_provider TEXT);
    CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, email_verified INTEGER NOT NULL DEFAULT 0, image TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE member (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', created_at INTEGER NOT NULL);
    CREATE TRIGGER no_user_write BEFORE INSERT ON user BEGIN SELECT RAISE(ABORT, 'user writes forbidden'); END;
    CREATE TRIGGER no_member_write BEFORE INSERT ON member BEGIN SELECT RAISE(ABORT, 'member writes forbidden'); END;
    CREATE TABLE report_templates (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL, instructions TEXT NOT NULL, created_by TEXT NOT NULL, created_by_user_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE reports (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, summary TEXT NOT NULL, html TEXT NOT NULL, skill TEXT, template_id TEXT, created_by TEXT NOT NULL, created_by_user_id TEXT NOT NULL, size_bytes INTEGER NOT NULL, skills_outdated INTEGER, share_token TEXT, shared_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE gsc_connections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE, site_url TEXT NOT NULL, platform TEXT, platform_handle TEXT, connected_by_user_id TEXT NOT NULL, gsc_account_id TEXT, connected_account_email TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ga4_connections (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE, property_id TEXT NOT NULL, property_display_name TEXT NOT NULL, property_time_zone TEXT NOT NULL, property_currency_code TEXT NOT NULL, connected_by_user_id TEXT NOT NULL, ga4_account_id TEXT NOT NULL, connected_account_email TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE saved_keywords (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, keyword TEXT NOT NULL, location_code INTEGER NOT NULL DEFAULT 2840, language_code TEXT NOT NULL DEFAULT 'en', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(project_id, keyword, location_code, language_code));
    CREATE TABLE saved_keyword_tags (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, normalized_name TEXT NOT NULL, color TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(project_id, normalized_name));
    CREATE TABLE saved_keyword_tag_assignments (saved_keyword_id TEXT NOT NULL REFERENCES saved_keywords(id) ON DELETE CASCADE, tag_id TEXT NOT NULL REFERENCES saved_keyword_tags(id) ON DELETE CASCADE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(saved_keyword_id, tag_id));
    CREATE TABLE keyword_metrics (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, keyword TEXT NOT NULL, location_code INTEGER NOT NULL, language_code TEXT NOT NULL DEFAULT 'en', search_volume INTEGER, cpc REAL, competition REAL, keyword_difficulty INTEGER, intent TEXT, monthly_searches TEXT, fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(project_id, keyword, location_code, language_code));
    CREATE TABLE rank_check_runs (config_id TEXT NOT NULL, project_id TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE rank_tracking_configs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, domain TEXT NOT NULL, location_code INTEGER NOT NULL DEFAULT 2840, language_code TEXT NOT NULL DEFAULT 'en', devices TEXT NOT NULL DEFAULT 'both', serp_depth INTEGER NOT NULL DEFAULT 10, schedule_interval TEXT NOT NULL DEFAULT 'weekly', location_name TEXT, is_active INTEGER NOT NULL DEFAULT 1, last_checked_at TEXT, next_check_at TEXT, last_skip_reason TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    ${contextMigration}`);
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  publicJwk = await exportJWK(pair.publicKey);
  Object.assign(publicJwk, {
    kid: "growth-test-key",
    alg: "RS256",
    use: "sig",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ keys: [publicJwk] })),
  );
  const { createOpenSeoMcpServer } = await import("@/server/mcp/server");
  const { createWorkersOAuthMcpProps } = await import("@/server/mcp/context");
  createOpenSeoMcpServer(
    createWorkersOAuthMcpProps({
      userId: "ordinary-test-user",
      userEmail: "ordinary@example.invalid",
      organizationId: "shared-workspace",
      baseUrl: "https://seo.katot.dev",
    }),
  ); // Warm the ordinary full update schema in this isolate before personal HTTP initialization.
  ({ handleGrowthAutomationMcpRequest: transport } =
    await import("@/server/mcp/transport"));
});
afterAll(() => {
  vi.unstubAllGlobals();
  client.close();
});
beforeEach(async () => {
  await client.executeMultiple(
    `DELETE FROM project_key_pages; DELETE FROM project_competitors; DELETE FROM project_context_sections; DELETE FROM projects; DELETE FROM organization; INSERT INTO organization(id,name,slug,created_at) VALUES ('shared-workspace','Shared','shared-workspace',0),('other-org','Other','other-org',0); INSERT INTO projects(id,organization_id,name) VALUES ('${projectIds[0]}','shared-workspace','First'),('${projectIds[1]}','shared-workspace','Second'),('123e4567-e89b-42d3-a456-426614174002','shared-workspace','Third'),('123e4567-e89b-42d3-a456-426614174003','other-org','Foreign');`,
  );
});
async function token(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    aud: "growth-aud",
    iss: env.TEAM_DOMAIN,
    iat: now,
    exp: now + 300,
    type: "app",
    common_name: env.MCP_GROWTH_CLIENT_ID,
    ...overrides,
  })
    .setProtectedHeader({ alg: "RS256", kid: "growth-test-key" })
    .sign(privateKey);
}
async function request(
  method: string,
  params: Record<string, unknown> = {},
  opts: {
    token?: string;
    url?: string;
    methodHttp?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const jwt = opts.token ?? (await token());
  return transport(
    new Request(opts.url ?? "https://seo.katot.dev/mcp/growth", {
      method: opts.methodHttp ?? "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(method === "initialize"
          ? {}
          : {
              "MCP-Protocol-Version": "2026-07-28",
              "Mcp-Method": method,
              ...(typeof params.name === "string"
                ? { "Mcp-Name": params.name }
                : {}),
            }),
        "cf-access-jwt-assertion": jwt,
        ...opts.headers,
      },
      body:
        (opts.methodHttp ?? "POST") === "GET"
          ? undefined
          : JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params: {
                ...params,
                ...(method === "initialize"
                  ? {}
                  : {
                      _meta: {
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientCapabilities": {},
                      },
                    }),
              },
            }),
    }),
    env,
    ctx,
  );
}
async function call(name: string, args: Record<string, unknown> = {}) {
  return request("tools/call", { name, arguments: args });
}
async function result(response: Response) {
  const json: {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      tools?: Array<{ name: string }>;
    };
    error?: unknown;
  } = await response.json();
  return json;
}

describe("growth MCP HTTP and SQLite acceptance", () => {
  it("initializes, lists exactly the allowlist, and exposes only the configured projects", async () => {
    expect(
      (
        await request("initialize", {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "integration", version: "1" },
        })
      ).status,
    ).toBe(200);
    const { GROWTH_MCP_ALLOWED_TOOLS } =
      await import("@/server/mcp/growth-auth");
    const listing = await result(await request("tools/list"));
    const listed = listing.result?.tools?.map((tool) => tool.name) ?? [];
    expect(new Set(listed)).toEqual(new Set(GROWTH_MCP_ALLOWED_TOOLS));
    expect(listed).toHaveLength(GROWTH_MCP_ALLOWED_TOOLS.length);
    expect(listed).toContain("run_site_audit");
    expect(listed).toContain("get_audit_lighthouse");
    expect(listed).toContain("save_report");
    expect(listed).toContain("save_keywords");
    expect(
      (await result(await call("whoami"))).result?.structuredContent,
    ).toMatchObject({ creditsRemaining: null });
    const projects = await result(await call("list_projects"));
    expect(JSON.stringify(projects)).toContain(projectIds[0]);
    expect(JSON.stringify(projects)).toContain(projectIds[1]);
    expect(JSON.stringify(projects)).not.toContain(
      "123e4567-e89b-42d3-a456-426614174002",
    );
    expect(JSON.stringify(projects)).not.toContain(
      "123e4567-e89b-42d3-a456-426614174003",
    );
  });
  it("saves and reads project reports and clustered keywords only within configured projects", async () => {
    const savedReport = await result(
      await call("save_report", {
        projectId: projectIds[0],
        title: "Growth report — 2026-11-25",
        summary: "A concise report summary.",
        html: "<!doctype html><html><head><title>Growth report — 2026-11-25</title></head><body><h1>Growth report — 2026-11-25</h1></body></html>",
        skill: "seo-audit",
      }),
    );
    expect(savedReport.result?.isError).not.toBe(true);
    const reports = await result(
      await call("list_reports", { projectId: projectIds[0] }),
    );
    expect(JSON.stringify(reports)).toContain("Growth report — 2026-11-25");
    const reportId = savedReport.result?.structuredContent?.reportId;
    expect(reportId).toBeTypeOf("string");
    const attribution = await client.execute({
      sql: "SELECT created_by_user_id FROM reports WHERE id = ?",
      args: [String(reportId)],
    });
    expect(attribution.rows[0]?.created_by_user_id).toBe(
      "service:openseo-growth-automation",
    );
    const report = await result(
      await call("get_report", {
        projectId: projectIds[0],
        reportId,
        includeHtml: true,
      }),
    );
    expect(JSON.stringify(report)).toContain("<h1>Growth report");

    const savedKeywords = await result(
      await call("save_keywords", {
        projectId: projectIds[0],
        keywords: ["growth integration keyword"],
        tags: ["integration cluster"],
      }),
    );
    expect(
      savedKeywords.result?.isError,
      JSON.stringify(savedKeywords),
    ).not.toBe(true);
    const keywords = await result(
      await call("list_saved_keywords", { projectId: projectIds[0] }),
    );
    expect(JSON.stringify(keywords)).toContain("growth integration keyword");
    expect(JSON.stringify(keywords)).toContain("integration cluster");

    for (const name of ["save_report", "save_keywords"]) {
      const outside = await result(
        await call(name, {
          projectId: "123e4567-e89b-42d3-a456-426614174002",
          ...(name === "save_report"
            ? {
                title: "Outside",
                summary: "Summary",
                html: "<html><body><h1>Outside</h1></body></html>",
              }
            : { keywords: ["outside keyword"] }),
        }),
      );
      expect(outside.result?.isError).toBe(true);
      const foreign = await result(
        await call(name, {
          projectId: "123e4567-e89b-42d3-a456-426614174003",
          ...(name === "save_report"
            ? {
                title: "Foreign",
                summary: "Summary",
                html: "<html><body><h1>Foreign</h1></body></html>",
              }
            : { keywords: ["foreign keyword"] }),
        }),
      );
      expect(foreign.result?.isError).toBe(true);
    }
  });
  it("rejects audit starts and Lighthouse reads for unconfigured projects", async () => {
    for (const [name, args] of [
      [
        "run_site_audit",
        {
          projectId: "123e4567-e89b-42d3-a456-426614174002",
          url: "https://example.com",
        },
      ],
      [
        "get_audit_lighthouse",
        { projectId: "123e4567-e89b-42d3-a456-426614174002" },
      ],
      [
        "run_site_audit",
        {
          projectId: "123e4567-e89b-42d3-a456-426614174003",
          url: "https://example.com",
        },
      ],
      [
        "get_audit_lighthouse",
        { projectId: "123e4567-e89b-42d3-a456-426614174003" },
      ],
    ] as const) {
      const denied = await result(await call(name, args));
      expect(denied.result?.isError).toBe(true);
    }
  });
  it("denies every write, job-start, tracking, and deletion tool and every unconfigured project, without changing data", async () => {
    const snapshotSql =
      "SELECT (SELECT count(*) FROM project_context_sections) sections, (SELECT count(*) FROM project_competitors) competitors, (SELECT count(*) FROM project_key_pages) pages";
    const before = await client.execute(snapshotSql);
    for (const name of [
      "update_project_context",
      "save_ai_visibility_tracker",
      "run_ai_visibility_check",
      "set_ai_visibility_schedule",
      "complete_ai_research_setup",
      "explore_prompt",
      "create_rank_tracker",
      "create_gateway_rank_tracker",
      "run_rank_tracker",
      "delete_site_audit",
      "delete_report",
      "set_report_sharing",
      "remove_saved_keywords",
      "set_google_analytics_property",
      "set_search_console_site",
    ]) {
      const denied = await result(await call(name, {}));
      expect(denied.error !== undefined || denied.result?.isError).toBe(true);
    }
    const readback = await result(
      await call("get_project_context", { projectId: projectIds[0] }),
    );
    expect(readback.result?.isError).not.toBe(true);
    for (const name of [
      "get_project_context",
      "get_ai_visibility_tracker",
      "estimate_ai_visibility_cost",
      "list_saved_keywords",
    ]) {
      const outside = await result(
        await call(name, { projectId: "123e4567-e89b-42d3-a456-426614174002" }),
      );
      expect(outside.result?.isError).toBe(true);
      const foreign = await result(
        await call(name, { projectId: "123e4567-e89b-42d3-a456-426614174003" }),
      );
      expect(foreign.result?.isError).toBe(true);
    }
    expect(await client.execute(snapshotSql)).toEqual(before);
  });
  it("fails closed for invalid credentials and unsafe update shapes", async () => {
    const invalid = await token({ common_name: "wrong-client" });
    expect((await request("tools/list", {}, { token: invalid })).status).toBe(
      403,
    );
    expect(
      (
        await request(
          "tools/list",
          {},
          { token: await token({ type: "human" }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await request(
          "tools/list",
          {},
          { token: await token({ aud: "wrong-audience" }) },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await request(
          "tools/list",
          {},
          { token: await token({ iss: "https://wrong.example" }) },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await request(
          "tools/list",
          {},
          { token: await token({ exp: Math.floor(Date.now() / 1000) - 30 }) },
        )
      ).status,
    ).toBe(401);
    const attacker = await generateKeyPair("RS256");
    const badSignature = await new SignJWT({
      aud: "growth-aud",
      iss: env.TEAM_DOMAIN,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      type: "app",
      common_name: env.MCP_GROWTH_CLIENT_ID,
    })
      .setProtectedHeader({ alg: "RS256", kid: "growth-test-key" })
      .sign(attacker.privateKey);
    expect(
      (await request("tools/list", {}, { token: badSignature })).status,
    ).toBe(401);
  });
  it("rejects raw route, method, forwarded-host bypass, and malformed or colliding bindings", async () => {
    expect(
      (
        await request(
          "tools/list",
          {},
          { url: "https://seo.katot.dev/mcp?x=1" },
        )
      ).status,
    ).toBe(403);
    expect(
      (await request("tools/list", {}, { methodHttp: "GET" })).status,
    ).toBe(403);
    expect(
      (
        await request(
          "tools/list",
          {},
          {
            headers: { "x-forwarded-host": "seo.katot.dev" },
            url: "https://evil.test/mcp/growth",
          },
        )
      ).status,
    ).toBe(403);
    for (const bad of [
      { ...env, MCP_GROWTH_PROJECT_IDS: "not-json" },
      { ...env, MCP_GROWTH_AUD: env.MCP_GATEWAY_AUD },
      { ...env, MCP_GROWTH_AUD: env.MCP_PERSONAL_AUD },
      { ...env, MCP_GROWTH_CLIENT_ID: env.MCP_PERSONAL_CLIENT_ID },
      { ...env, MCP_GROWTH_CLIENT_ID: env.MCP_GATEWAY_CLIENT_ID },
    ]) {
      const response = await transport(
        new Request("https://seo.katot.dev/mcp/growth", {
          method: "POST",
          headers: { "cf-access-jwt-assertion": await token() },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
        bad,
        ctx,
      );
      expect(response.status).toBe(503);
    }
  });
});
