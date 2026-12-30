/** What an Agent's own ssh runs with (`SshSecrets.agentEnvironment`). */
export const AGENT_SSH_VARIABLES = [
	"SSH_AUTH_SOCK",
	"SSH_ASKPASS",
	"SSH_ASKPASS_REQUIRE",
] as const;

export type AgentSshVariable = (typeof AGENT_SSH_VARIABLES)[number];

/** ssh asks the askpass, never a terminal. */
export const ASKPASS_FORCED = "force";
