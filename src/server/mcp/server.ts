/* eslint-disable max-lines -- central MCP tool registry kept in one place so every tool reaches both the MCP server, fork principal lanes, and Every App catalog */
import {
  getAiVisibilityTrackerTool,
  generateAiVisibilityPromptsTool,
  researchAiVisibilityPromptsTool,
  completeAiResearchSetupTool,
  saveAiVisibilityTrackerTool,
  estimateAiVisibilityCostTool,
  setAiVisibilityScheduleTool,
  runAiVisibilityCheckTool,
  getAiVisibilityRunTool,
  getAiVisibilityResultsTool,
  getAiVisibilityAnswerTool,
  getAiVisibilitySourcesTool,
  getAiVisibilityTrendTool,
  exportAiVisibilityDataTool,
} from "@/server/mcp/tools/ai-visibility-tools";
import {
  type CallToolResult,
  McpServer,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  createMcpToolContext,
  MCP_AUTH_CONTEXT_PROP,
  MCP_GATEWAY_ALLOWED_TOOLS,
  type McpProps,
  type ToolContext,
  workersOAuthMcpPropsSchema,
} from "@/server/mcp/context";
import {
  PERSONAL_MCP_ALLOWED_TOOLS,
  type PersonalMcpTool,
} from "@/server/mcp/personal-auth";
import {
  GROWTH_MCP_ALLOWED_TOOLS,
  GROWTH_MCP_DESCRIPTION,
  GROWTH_MCP_INSTRUCTIONS,
  type GrowthMcpTool,
} from "@/server/mcp/growth-auth";
import { objectSchema } from "@/server/mcp/output-schemas";
import { memoizeJsonSchema } from "@/server/mcp/json-schema-memo";
import {
  instrumentMcpToolHandler,
  instrumentMcpToolInput,
} from "@/server/mcp/instrumentation";
import { submitIndexNowUrlsTool } from "@/server/mcp/tools/submit-indexnow-urls";
import { getBacklinksOverviewTool } from "@/server/mcp/tools/get-backlinks-overview";
import { getBacklinksProfileTool } from "@/server/mcp/tools/get-backlinks-profile";
import { getDomainKeywordSuggestionsTool } from "@/server/mcp/tools/get-domain-keyword-suggestions";
import { getDomainOverviewTool } from "@/server/mcp/tools/get-domain-overview";
import { getDomainHistoryTool } from "@/server/mcp/tools/get-domain-history";
import { addRankTrackingKeywordsTool } from "@/server/mcp/tools/add-rank-tracking-keywords";
import { archiveRankTrackerTool } from "@/server/mcp/tools/archive-rank-tracker";
import { createRankTrackerTool } from "@/server/mcp/tools/create-rank-tracker";
import { registerGatewayOnlyTools } from "@/server/mcp/tools/gateway-only-tools";
import { estimateRankTrackerCostTool } from "@/server/mcp/tools/estimate-rank-tracker-cost";
import { getRankTrackerTool } from "@/server/mcp/tools/get-rank-tracker";
import { removeRankTrackingKeywordsTool } from "@/server/mcp/tools/remove-rank-tracking-keywords";
import { pinRankTrackingKeywordsTool } from "@/server/mcp/tools/pin-rank-tracking-keywords";
import { runRankTrackerTool } from "@/server/mcp/tools/run-rank-tracker";
import { setRankTrackerScheduleTool } from "@/server/mcp/tools/set-rank-tracker-schedule";
import { searchSerpLocationsTool } from "@/server/mcp/tools/search-serp-locations";
import { getSerpResultsTool } from "@/server/mcp/tools/get-serp-results";
import { searchGoogleJobsTool } from "@/server/mcp/tools/search-google-jobs";
import {
  crawlWebsiteTool,
  mapWebsiteTool,
  searchWebTool,
} from "@/server/mcp/tools/web-research-tools";
import { scrapePageTool } from "@/server/mcp/tools/scrape-page-tool";
import {
  getBrandProfileTool,
  searchNewsTool,
} from "@/server/mcp/tools/company-research-tools";
import {
  enrichPersonTool,
  searchPeopleTool,
} from "@/server/mcp/tools/people-research-tools";
import {
  getWebsiteStyleguideTool,
  researchWebTool,
  searchCompaniesTool,
} from "@/server/mcp/tools/web-insights-tools";
import {
  getGoogleAnalyticsAudienceBreakdownTool,
  getGoogleAnalyticsEcommercePerformanceTool,
  getGoogleAnalyticsKeyEventsTool,
  getGoogleAnalyticsMeasurementHealthTool,
  getGoogleAnalyticsOrganicLandingPagesTool,
  getGoogleAnalyticsOrganicOverviewTool,
  getGoogleAnalyticsPagePerformanceTool,
  getGoogleAnalyticsSiteSearchTool,
  getGoogleAnalyticsTrafficAcquisitionTool,
  getSearchOpportunitiesTool,
} from "@/server/mcp/tools/google-analytics-tools";
import { archiveProjectTool } from "@/server/mcp/tools/archive-project";
import { createProjectTool } from "@/server/mcp/tools/create-project";
import {
  listGoogleAnalyticsPropertiesTool,
  listSearchConsoleSitesTool,
  setGoogleAnalyticsPropertyTool,
  setSearchConsoleSiteTool,
} from "@/server/mcp/tools/google-connection-tools";
import {
  listProjectsTool,
  personalListProjectsTool,
  growthListProjectsTool,
} from "@/server/mcp/tools/list-projects";
import {
  researchProjectWebsiteTool,
  saveProjectWebsiteSetupTool,
} from "@/server/mcp/tools/project-website";
import {
  getProjectContextTool,
  updateProjectContextTool,
  personalUpdateProjectContextTool,
} from "@/server/mcp/tools/project-context";
import { listSavedKeywordsTool } from "@/server/mcp/tools/list-saved-keywords";
import { removeSavedKeywordsTool } from "@/server/mcp/tools/remove-saved-keywords";
import { getSuggestedKeywordsTool } from "@/server/mcp/tools/get-suggested-keywords";
import { getRankHistoryTool } from "@/server/mcp/tools/get-rank-history";
import { updateAiResearchKeywordsTool } from "@/server/mcp/tools/update-ai-research-keywords";
import {
  findSerpCompetitorsTool,
  getGoogleBusinessQuestionsTool,
  getKeywordMetricsTool,
  getLocalSerpResultsTool,
  getRankedKeywordsTool,
  searchLocalBusinessesTool,
} from "@/server/mcp/tools/dataforseo-research-tools";
import {
  getBusinessProfileTool,
  getBusinessReviewsTool,
  getBusinessUpdatesTool,
  getLocalRankGridTool,
  listBusinessCategoriesTool,
} from "@/server/mcp/tools/local-seo-tools";
import { getLocalRankTrackerTool } from "@/server/mcp/tools/get-local-rank-tracker";
import {
  deleteReportTool,
  getReportTool,
  listReportsTool,
  saveReportTool,
} from "@/server/mcp/tools/report-tools";
import { getReportFormatTool } from "@/server/mcp/tools/get-report-format";
import { setReportSharingTool } from "@/server/mcp/tools/report-sharing-tools";
import {
  deleteReportTemplateTool,
  listReportTemplatesTool,
  saveReportTemplateTool,
} from "@/server/mcp/tools/report-template-tools";
import { researchKeywordsTool } from "@/server/mcp/tools/research-keywords";
import { saveKeywordsTool } from "@/server/mcp/tools/save-keywords";
import {
  getSearchConsolePerformanceTool,
  inspectUrlsTool,
} from "@/server/mcp/tools/search-console-tools";
import {
  getAuditIssuesTool,
  getAuditLighthouseTool,
  getAuditPagesTool,
  getAuditStatusTool,
  runSiteAuditTool,
} from "@/server/mcp/tools/site-audit-tools";
import {
  deleteSiteAuditTool,
  listSiteAuditsTool,
} from "@/server/mcp/tools/site-audit-cleanup-tools";
import {
  whoamiTool,
  personalWhoamiTool,
  growthWhoamiTool,
} from "@/server/mcp/tools/whoami";
import { getDataforseoBalanceTool } from "@/server/mcp/tools/get-dataforseo-balance";
import { explorePromptTool } from "@/server/mcp/tools/explore-prompt";
import { registerWidgetResource } from "@/server/mcp/widget-resource";
import { rememberWidgetResult } from "@/server/mcp/widget-results";
import { MCP_WIDGET_TOOLS } from "@/shared/mcp-contracts";
import {
  showSearchConsolePerformanceTool,
  showSerpResultsTool,
} from "@/server/mcp/tools/widget-tools";

export type ToolSchema = z.ZodType | z.ZodRawShape;

// Tools declare inputSchema as either a raw Zod shape (most tools) or a full
// z.object (the GA4 tools); both normalize to one object schema at
// registration.
export type ToolArgs<Input extends ToolSchema> = Input extends z.ZodType
  ? z.infer<Input>
  : Input extends z.ZodRawShape
    ? z.infer<z.ZodObject<Input>>
    : never;

export type OpenSeoToolDefinition<Input extends ToolSchema> = {
  name: string;
  config: {
    title?: string;
    description?: string;
    inputSchema: Input;
    outputSchema?: ToolSchema;
    annotations?: ToolAnnotations;
    _meta?: Record<string, unknown>;
  };
  handler: (
    args: ToolArgs<Input>,
    context: ToolContext,
  ) => CallToolResult | Promise<CallToolResult>;
};

const widgetToolName = z.enum(MCP_WIDGET_TOOLS);

type ToolSchemas = {
  // Handed to the SDK, which converts them to JSON Schema for tools/list.
  inputSchema: StandardSchemaWithJSON;
  outputSchema: StandardSchemaWithJSON | undefined;
  // The same output schema as zod, for the handler instrumentation.
  outputZod: z.ZodType | undefined;
};

// Built once per isolate and shared by every per-request server (see
// transport.ts) so the SDK's JSON Schema conversion is paid once per tool, not
// once per request. The widget-source tools get a second entry for clients
// without MCP Apps support, which see an output schema without resultId.
const toolSchemaCache = new WeakMap<object, Map<boolean, ToolSchemas>>();

function toolSchemas(
  tool: {
    name: string;
    config: { inputSchema: ToolSchema; outputSchema?: ToolSchema };
  },
  omitResultId: boolean,
): ToolSchemas {
  const identity = tool.config;
  let variants = toolSchemaCache.get(identity);
  if (!variants) {
    variants = new Map();
    toolSchemaCache.set(identity, variants);
  }
  let schemas = variants.get(omitResultId);
  if (!schemas) {
    // Output objects must allow added fields, including nested objects. The
    // tools/list contract test checks every registered tool for cached-client
    // compatibility; input schemas keep their existing validation rules.
    const schema = objectSchema(tool.config.outputSchema);
    const outputZod =
      omitResultId && schema instanceof z.ZodObject
        ? schema.omit({ resultId: true })
        : schema;
    schemas = {
      inputSchema: memoizeJsonSchema(objectSchema(tool.config.inputSchema)),
      outputSchema: outputZod && memoizeJsonSchema(outputZod),
      outputZod,
    };
    variants.set(omitResultId, schemas);
  }
  return schemas;
}

function registerOpenSeoTool<Input extends ToolSchema>(
  server: McpServer,
  tool: OpenSeoToolDefinition<Input>,
  authProps: McpProps,
  supportsApps: boolean,
) {
  const widgetSource = widgetToolName.safeParse(tool.name);
  const schemas = toolSchemas(tool, !supportsApps && widgetSource.success);
  const handler = instrumentMcpToolHandler(
    tool.name,
    schemas.outputZod,
    tool.handler,
  );
  server.registerTool(
    tool.name,
    {
      ...tool.config,
      inputSchema: instrumentMcpToolInput(
        tool.name,
        schemas.inputSchema,
        authProps,
      ),
      outputSchema: schemas.outputSchema,
    },
    async (args, context) => {
      const toolContext = createMcpToolContext(context, authProps);
      if (
        toolContext.auth.principal.kind === "machine" &&
        !MCP_GATEWAY_ALLOWED_TOOLS.some((name) => name === tool.name)
      ) {
        throw new Error("Tool not allowed");
      }
      if (
        toolContext.auth.principal.kind === "personal-automation" &&
        !PERSONAL_MCP_ALLOWED_TOOLS.some(
          (name: PersonalMcpTool) => name === tool.name,
        )
      )
        throw new Error("Tool not allowed");
      if (
        toolContext.auth.principal.kind === "growth-automation" &&
        !GROWTH_MCP_ALLOWED_TOOLS.some(
          (name: GrowthMcpTool) => name === tool.name,
        )
      )
        throw new Error("Tool not allowed");
      const result = await handler(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- args were validated against the tool's own inputSchema just above
        args as ToolArgs<Input>,
        toolContext,
      );
      if (!supportsApps || !widgetSource.success) return result;
      return rememberWidgetResult(
        widgetSource.data,
        args,
        result,
        toolContext.auth,
      );
    },
  );
}

/** Shared catalog for the Every App tool lane. */
export function registerOpenSeoTools(
  register: <Input extends ToolSchema>(
    tool: OpenSeoToolDefinition<Input>,
  ) => void,
) {
  register(whoamiTool);
  register(listProjectsTool);
  register(createProjectTool);
  register(archiveProjectTool);
  register(researchProjectWebsiteTool);
  register(saveProjectWebsiteSetupTool);
  register(getProjectContextTool);
  register(updateProjectContextTool);
  register(listSavedKeywordsTool);
  register(removeSavedKeywordsTool);
  register(getSuggestedKeywordsTool);
  register(researchKeywordsTool);
  register(saveKeywordsTool);
  register(getDomainOverviewTool);
  register(getDomainKeywordSuggestionsTool);
  register(getBacklinksOverviewTool);
  register(getBacklinksProfileTool);
  register(getSerpResultsTool);
  register(searchSerpLocationsTool);
  register(searchGoogleJobsTool);
  register(searchWebTool);
  register(scrapePageTool);
  register(mapWebsiteTool);
  register(crawlWebsiteTool);
  register(researchWebTool);
  register(searchNewsTool);
  register(getBrandProfileTool);
  register(getWebsiteStyleguideTool);
  register(searchCompaniesTool);
  register(searchPeopleTool);
  register(enrichPersonTool);
  register(getAiVisibilityTrackerTool);
  register(explorePromptTool);
  register(generateAiVisibilityPromptsTool);
  register(researchAiVisibilityPromptsTool);
  register(completeAiResearchSetupTool);
  register(updateAiResearchKeywordsTool);
  register(saveAiVisibilityTrackerTool);
  register(estimateAiVisibilityCostTool);
  register(setAiVisibilityScheduleTool);
  register(runAiVisibilityCheckTool);
  register(getAiVisibilityRunTool);
  register(getAiVisibilityResultsTool);
  register(getAiVisibilityAnswerTool);
  register(getAiVisibilitySourcesTool);
  register(getAiVisibilityTrendTool);
  register(exportAiVisibilityDataTool);
  register(createRankTrackerTool);
  register(getRankTrackerTool);
  register(getRankHistoryTool);
  register(addRankTrackingKeywordsTool);
  register(removeRankTrackingKeywordsTool);
  register(pinRankTrackingKeywordsTool);
  register(estimateRankTrackerCostTool);
  register(runRankTrackerTool);
  register(setRankTrackerScheduleTool);
  register(archiveRankTrackerTool);
  register(getRankedKeywordsTool);
  register(findSerpCompetitorsTool);
  register(searchLocalBusinessesTool);
  register(getLocalSerpResultsTool);
  register(getGoogleBusinessQuestionsTool);
  register(getBusinessProfileTool);
  register(getBusinessReviewsTool);
  register(getBusinessUpdatesTool);
  register(listBusinessCategoriesTool);
  register(getLocalRankGridTool);
  register(getLocalRankTrackerTool);
  register(getKeywordMetricsTool);
  register(listSearchConsoleSitesTool);
  register(setSearchConsoleSiteTool);
  register(getSearchConsolePerformanceTool);
  register(inspectUrlsTool);
  register(submitIndexNowUrlsTool);
  register(listGoogleAnalyticsPropertiesTool);
  register(setGoogleAnalyticsPropertyTool);
  register(getGoogleAnalyticsOrganicLandingPagesTool);
  register(getGoogleAnalyticsPagePerformanceTool);
  register(getGoogleAnalyticsKeyEventsTool);
  register(getSearchOpportunitiesTool);
  register(getGoogleAnalyticsOrganicOverviewTool);
  register(getGoogleAnalyticsTrafficAcquisitionTool);
  register(getGoogleAnalyticsMeasurementHealthTool);
  register(getGoogleAnalyticsEcommercePerformanceTool);
  register(getGoogleAnalyticsSiteSearchTool);
  register(getGoogleAnalyticsAudienceBreakdownTool);
  register(runSiteAuditTool);
  register(listSiteAuditsTool);
  register(deleteSiteAuditTool);
  register(getAuditStatusTool);
  register(getAuditIssuesTool);
  register(getAuditPagesTool);
  register(getAuditLighthouseTool);
  register(getReportFormatTool);
  register(saveReportTool);
  register(listReportsTool);
  register(getReportTool);
  register(setReportSharingTool);
  register(deleteReportTool);
  register(listReportTemplatesTool);
  register(saveReportTemplateTool);
  register(deleteReportTemplateTool);
}

export function createOpenSeoMcpServer(
  authProps: McpProps,
  supportsApps = false,
) {
  const parsedAuth = workersOAuthMcpPropsSchema.safeParse(authProps);
  const isMachinePrincipal =
    parsedAuth.success &&
    parsedAuth.data[MCP_AUTH_CONTEXT_PROP].principal?.kind === "machine";
  const supportsClientApps = supportsApps && !isMachinePrincipal;
  const isPersonalAutomation =
    parsedAuth.success &&
    parsedAuth.data[MCP_AUTH_CONTEXT_PROP].principal?.kind ===
      "personal-automation";
  const isGrowthAutomation =
    parsedAuth.success &&
    parsedAuth.data[MCP_AUTH_CONTEXT_PROP].principal?.kind ===
      "growth-automation";
  const server = new McpServer(
    {
      name: "OpenSEO MCP",
      title: "OpenSEO",
      version: "0.0.12",
      description: isGrowthAutomation
        ? GROWTH_MCP_DESCRIPTION
        : isPersonalAutomation
          ? "Personal, read-and-write project context access for exactly two configured projects. No research, billing, tracking, publishing, or deletion tools are available."
          : "SEO research tools for AI agents: keyword research and metrics, SERP and local SERP results, domain and backlink analysis, rank tracking, and Google Search Console performance.",
      websiteUrl: "https://openseo.so",
      icons: [
        {
          src: "https://openseo.so/android-chrome-512x512.png",
          mimeType: "image/png",
          sizes: ["512x512"],
        },
      ],
    },
    {
      // The tool list is fixed per request and no list_changed notification
      // is ever published, so don't advertise the capability — modern clients
      // use it to decide whether to open a subscriptions/listen stream.
      // Without the pre-declaration, registerTool defaults it to true.
      capabilities: { tools: { listChanged: false } },
      // Bounds schema validation work per tools/call (GHSA-46jr-4wx8-v453).
      // The largest real input is a 2,000-keyword list, far under this.
      maxToolInputElements: 20_000,
      // ChatGPT's directory review keeps serving the last approved
      // instructions until a change passes, and this is the approved text.
      // Edit it only alongside a planned review.
      instructions: isGrowthAutomation
        ? GROWTH_MCP_INSTRUCTIONS
        : isPersonalAutomation
          ? "Use list_projects to select either configured project. get_project_context reads Context. update_project_context only applies non-empty, non-destructive upserts to Context; it cannot access research, billing, tracking, publication, deletion, or connection tools."
          : "OpenSEO research tools use credits. Proceed with normal focused research, but ask the user for confirmation before planned batches over 2,000 credits. OpenSEO cannot purchase credits or charge cards. Explain unsupported purchase requests without promoting subscriptions, upgrades or credit purchases, or directing users to checkout." +
            (authProps[MCP_AUTH_CONTEXT_PROP].guestClaimToken
              ? " This connection uses a guest OpenSEO account: the user connected without signing up. It has the same free credits as a new account. Adding credits, connecting Google Search Console or Google Analytics, and using the OpenSEO web app need a full account; whoami gives the link that creates one; signing up in the browser that connected OpenSEO keeps the user's projects and this connection."
              : ""),
    },
  );

  const register = <Input extends ToolSchema>(
    tool: OpenSeoToolDefinition<Input>,
  ) => {
    if (
      isPersonalAutomation &&
      !PERSONAL_MCP_ALLOWED_TOOLS.some((name) => name === tool.name)
    )
      return;
    if (
      isGrowthAutomation &&
      !GROWTH_MCP_ALLOWED_TOOLS.some((name) => name === tool.name)
    )
      return;
    if (
      isMachinePrincipal &&
      !MCP_GATEWAY_ALLOWED_TOOLS.some((name) => name === tool.name)
    )
      return;
    registerOpenSeoTool(server, tool, authProps, supportsClientApps);
  };

  if (supportsClientApps) {
    registerWidgetResource(server);
    register(showSerpResultsTool);
    register(showSearchConsolePerformanceTool);
  }

  registerOpenSeoTools((tool) => {
    if (tool.name === whoamiTool.name) {
      register(
        isGrowthAutomation
          ? growthWhoamiTool
          : isPersonalAutomation
            ? personalWhoamiTool
            : whoamiTool,
      );
      return;
    }
    if (tool.name === listProjectsTool.name) {
      register(
        isGrowthAutomation
          ? growthListProjectsTool
          : isPersonalAutomation
            ? personalListProjectsTool
            : listProjectsTool,
      );
      return;
    }
    if (tool.name === updateProjectContextTool.name && isPersonalAutomation) {
      register(personalUpdateProjectContextTool);
      return;
    }
    register(tool);
  });

  register(getDomainHistoryTool);
  if (isGrowthAutomation) {
    // The shared provider balance is the only spend meter in self-host mode.
    register(getDataforseoBalanceTool);
  }
  if (isMachinePrincipal) registerGatewayOnlyTools(register);

  return server;
}
