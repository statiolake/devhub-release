import { anAgentProfileId } from "../ids.testKit.js";
import type { AgentProfileId } from "../ids.js";
import type { ConfiguredAgentProfile } from "./agentProfiles.js";

export const aConfiguredAgentProfile = (
  over: Partial<ConfiguredAgentProfile> = {},
): ConfiguredAgentProfile => ({
  kind: "claude",
  id: anAgentProfileId("codex"),
  args: [],
  env: {},
  display_name: "Codex",
  command: "codex",
  ...over,
});

export const claudeNamed = (
  id: AgentProfileId,
  more: Partial<ConfiguredAgentProfile> = {},
): ConfiguredAgentProfile =>
  aConfiguredAgentProfile({
    id,
    display_name: id,
    kind: "claude",
    command: id,
    secret_env: {},
    ...more,
  });
