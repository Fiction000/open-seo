import { canWorkInProjects } from "@/lib/org-permissions";
import { ProjectService } from "@/server/features/projects/services/ProjectService";
import { AppError } from "@/server/lib/errors";
import { buildBillingCustomer, type ToolContext } from "@/server/mcp/context";

type ProjectScopedArgs = {
  projectId: string;
};

async function requireProjectAccess(
  toolContext: ToolContext,
  projectId: string,
) {
  const { baseUrl, ...auth } = toolContext.auth;

  if (
    (auth.principal.kind === "personal-automation" ||
      auth.principal.kind === "growth-automation") &&
    !auth.principal.projectIds.includes(projectId)
  ) {
    throw new AppError("FORBIDDEN");
  }

  // User-scoped credentials have no org binding: derive the org from the
  // project row, then authorize via the caller's membership in that org. The
  // returned auth is rebound to the project's org + the member's role there,
  // so billing and every downstream org read follow the project.
  if (auth.orgScope === "user") {
    const { AuthRepository } =
      await import("@/server/auth/repositories/AuthRepository");
    const organizationId =
      await ProjectService.getProjectOrganizationId(projectId);
    const membership = organizationId
      ? await AuthRepository.getMembership(auth.userId, organizationId)
      : null;
    const projectAuth =
      organizationId && membership && canWorkInProjects(membership.role)
        ? {
            ...auth,
            organizationId,
            role: membership.role,
          }
        : null;
    const project = projectAuth
      ? await ProjectService.getAccessibleProject(projectAuth, projectId)
      : null;
    // One FORBIDDEN for both unknown project and non-membership, so probing
    // with foreign project ids can't distinguish "exists" from "no access".
    if (!projectAuth || !project) {
      throw new AppError("FORBIDDEN");
    }

    // instrumentMcpToolHandler wraps outside this gate and reads
    // toolContext.auth after the handler returns, so the usage event and the
    // activation milestone credit the project's org, not the fallback one.
    toolContext.auth = { ...projectAuth, baseUrl };
    return {
      auth: projectAuth,
      baseUrl,
      billing: buildBillingCustomer(projectAuth, projectId),
      project,
    };
  }

  // Authorize the caller-supplied projectId against the credential's bound
  // organization and, for a member, the projects picked for them.
  const project = await ProjectService.getAccessibleProject(auth, projectId);
  if (!project) {
    throw new AppError("NOT_FOUND");
  }

  return {
    auth,
    baseUrl,
    billing: buildBillingCustomer(auth, projectId),
    // The row is already fetched for the auth gate; exposing it lets tools
    // fall back to the project's default market without another query.
    project,
  };
}

type McpProjectAuthContext = Awaited<ReturnType<typeof requireProjectAccess>>;

// Only this wrapper can supply the marker the registry requires on project tools.
const projectAccess = Symbol("withMcpProjectAuth");
export type ProjectAuthorized = { [projectAccess]: true };

export function withMcpProjectAuth<TArgs extends ProjectScopedArgs, TResult>(
  handler: (
    args: TArgs,
    context: McpProjectAuthContext,
  ) => Promise<TResult> | TResult,
) {
  const wrapped = async (args: TArgs, toolContext: ToolContext) => {
    const context = await requireProjectAccess(toolContext, args.projectId);
    return handler(args, context);
  };
  wrapped[projectAccess] = true as const;
  return wrapped;
}
