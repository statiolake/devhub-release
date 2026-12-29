/** A whole one of what `model/configTables/agentProfiles.ts` declares, for the tests that make them. */

import { anAgentProfileId } from "../ids.testKit.js";
import type { AgentProfileId } from "../ids.js";
import type { ConfiguredAgentProfile } from "./agentProfiles.js";

/** A whole `ConfiguredAgentProfile`: a test names what its case is about. */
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

/** A Claude Code profile that is called by its id. */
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
