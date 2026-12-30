/**
 * Who DevHub says it is to a vendor's server, in the `clientInfo` Codex's and
 * ACP's `initialize` both take.
 */
export const devhubClient = (version: string) => ({
	name: "devhub",
	title: "DevHub",
	version,
});
