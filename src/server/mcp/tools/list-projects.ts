import { canWorkInProjects } from "@/lib/org-permissions";
import { AuthRepository } from "@/server/auth/repositories/AuthRepository";
import { ProjectService } from "@/server/features/projects/services/ProjectService";
import { mcpResponse } from "@/server/mcp/formatters";
import { type ToolContext } from "@/server/mcp/context";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { buildDashboardUrl } from "@/server/mcp/urls";
import { AppError } from "@/server/lib/errors";
import { parseResearchTarget } from "@/shared/researchScope";
import { z } from "zod";

const inputSchema = {
  domain: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Only list projects for this website, e.g. acme.com. A URL or a www. address works too. Omit to list every project.",
    ),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

// Project domains are stored as bare lowercase hosts (projects.ts), which is
// what parseResearchTarget reduces a URL or www. address to.
function hostnameFilter(domain: string) {
  const parsed = parseResearchTarget(domain);
  if (!parsed.ok) {
    throw new AppError(
      "VALIDATION_ERROR",
      `domain: ${parsed.message}. Pass a website such as acme.com, or omit domain to list every project.`,
    );
  }
  return parsed.target.hostname;
}

// The org(s) whose projects the caller can see. Pinned credentials (self-host,
// Sam) see the bound org; user-scoped credentials (hosted OAuth tokens and API
// keys) see every organization the user belongs to, labeled so the agent can
// tell same-named projects apart.
async function listVisibleProjects(auth: Omit<ToolContext["auth"], "baseUrl">) {
  if (auth.orgScope !== "user") {
    const projects = await ProjectService.listProjects(auth);
    return projects.map((project) => ({
      ...project,
      organization: undefined,
      organizationId: undefined,
    }));
  }

  const memberships = await AuthRepository.listMembershipsForUser(auth.userId);
  const byOrg = await Promise.all(
    memberships
      .filter(({ role }) => canWorkInProjects(role))
      .map(async (membership) => {
        const projects = await ProjectService.listProjects({
          organizationId: membership.organizationId,
          userId: auth.userId,
          role: membership.role,
        });
        return projects.map((project) => ({
          ...project,
          organization: membership.organizationName,
          organizationId: membership.organizationId,
        }));
      }),
  );
  return byOrg.flat();
}

export const listProjectsTool = {
  name: "list_projects",
  config: {
    title: "List projects",
    description:
      "List the user's projects with their id, name, domain, and default market. Use it whenever another OpenSEO tool needs a projectId: pass the project's id. When you know the website, pass domain: a workspace can hold hundreds of projects. Tools fall back to the project's default market when a call omits location or language. Uses no credits. When there is no project yet, use create_project.",
    inputSchema,
    outputSchema: z.looseObject({
      projects: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            domain: z.string().nullable().optional(),
            locationCode: z.number(),
            languageCode: z.string(),
            url: z.string(),
            organization: z.string().optional(),
            organizationId: z.string().optional(),
          })
          .passthrough(),
      ),
      ...optionalMetaOutputSchema,
    }),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: async (args: Args, context: ToolContext) => {
    const { baseUrl, ...auth } = context.auth;
    const hostname = args.domain ? hostnameFilter(args.domain) : null;
    const visibleProjects = await listVisibleProjects(auth);
    const allowedProjectIds =
      auth.principal.kind === "personal-automation" ||
      auth.principal.kind === "growth-automation"
        ? auth.principal.projectIds
        : undefined;
    const allProjects = allowedProjectIds
      ? visibleProjects.filter((project) =>
          allowedProjectIds.includes(project.id),
        )
      : visibleProjects;
    const projects = hostname
      ? allProjects.filter((p) => p.domain === hostname)
      : allProjects;
    const lines =
      projects.length === 0
        ? [
            hostname
              ? `No project for ${hostname} among ${allProjects.length}. If it is new, ask the user to confirm, then call create_project with domain ${hostname}; omit domain here to list every project.`
              : "No projects yet. Ask the user for their website, then call create_project with its domain. Creating a project uses no credits.",
          ]
        : projects.map(
            (p) =>
              `- ${p.id}  ${p.name}${p.domain ? ` (${p.domain})` : ""}${p.organization ? `  organization:${p.organization} [${p.organizationId}]` : ""}  market:${p.locationCode}/${p.languageCode}`,
          );
    return mcpResponse({
      text: `Projects${hostname ? ` for ${hostname}` : ""} (${projects.length}):\n${lines.join("\n")}`,
      meta: {
        url: buildDashboardUrl(baseUrl, "/"),
      },
      structuredContent: {
        projects: projects.map((p) => ({
          id: p.id,
          name: p.name,
          domain: p.domain,
          locationCode: p.locationCode,
          languageCode: p.languageCode,
          url: buildDashboardUrl(baseUrl, `/p/${p.id}`),
          ...(p.organization ? { organization: p.organization } : {}),
          ...(p.organizationId ? { organizationId: p.organizationId } : {}),
        })),
      },
    });
  },
};

export const personalListProjectsTool = {
  ...listProjectsTool,
  config: {
    ...listProjectsTool.config,
    description:
      "Lists only the two server-configured personal projects available on this automation-only lane. Uses no credits.",
  },
};

export const growthListProjectsTool = {
  ...listProjectsTool,
  config: {
    ...listProjectsTool.config,
    description:
      "Lists only the server-configured projects available on this read-only growth lane. Uses no credits.",
  },
};
