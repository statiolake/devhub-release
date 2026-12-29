/**
 * The variables an Agent's own ssh runs with (`SshSecrets.agentEnvironment`),
 * by name: what hands them on to an Agent's commands reads them here
 * (`main/agent/conversation/codex/commandEnvironment.ts`).
 */
export const AGENT_SSH_VARIABLES = [
	"SSH_AUTH_SOCK",
	"SSH_ASKPASS",
	"SSH_ASKPASS_REQUIRE",
] as const;

export type AgentSshVariable = (typeof AGENT_SSH_VARIABLES)[number];

/** What `SSH_ASKPASS_REQUIRE` is where DevHub set it: ssh asks the askpass, never a terminal. */
export const ASKPASS_FORCED = "force";
