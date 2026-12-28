import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import standalone from "../../../../wrangler.standalone.json";

vi.mock("cloudflare:workers", () => ({
  DurableObject: vi.fn(),
}));

import { OnboardingChatAgent } from "./RetainedOnboardingChatAgent";

it("returns a generic 410 without touching stored conversation state", async () => {
  const storage = new Proxy(
    {},
    {
      get() {
        throw new Error("retired storage must remain untouched");
      },
    },
  );
  const agent = new OnboardingChatAgent(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mocked base constructor needs no other runtime state; storage access must throw
    { storage } as unknown as DurableObjectState,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mocked base constructor and retired fetch never read environment bindings
    {} as Env,
  );

  const response = await agent.fetch(
    new Request("https://app.example/agents/onboarding_chat/session-secret"),
  );

  expect(response.status).toBe(410);
  expect(await response.text()).not.toContain("session-secret");
});

it("does not route requests to either retired chat namespace", () => {
  const server = readFileSync(
    new URL("../../../server.ts", import.meta.url),
    "utf8",
  );
  expect(server).not.toContain("routeAgentRequest");
  expect(server).toContain("RetiredChatStorage as SamChatAgent");
});

it("retains the legacy binding and never schedules its class deletion", () => {
  const config = readFileSync(
    new URL("../../../../wrangler.jsonc", import.meta.url),
    "utf8",
  );

  expect(config).toContain('"name": "ONBOARDING_CHAT"');
  expect(config).toContain('"class_name": "OnboardingChatAgent"');
  expect(config).not.toMatch(
    /"deleted_classes"\s*:\s*\[[^\]]*OnboardingChatAgent/,
  );
});

it("binds the onboarding namespace in standalone with its own SQLite migration", () => {
  expect(standalone.durable_objects.bindings).toContainEqual({
    name: "ONBOARDING_CHAT",
    class_name: "OnboardingChatAgent",
  });
  expect(standalone.migrations).toContainEqual({
    tag: "v3",
    new_sqlite_classes: ["OnboardingChatAgent"],
  });
});
