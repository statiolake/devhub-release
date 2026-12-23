/**
 * Who DevHub says it is to a vendor's server, in the `clientInfo` Codex's and
 * ACP's `initialize` both take. Codex answers with this name at the head of its
 * user agent.
 */
export const devhubClient = (version: string) => ({
	name: "devhub",
	title: "DevHub",
	version,
});
