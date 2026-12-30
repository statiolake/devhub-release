import type { DraftOwners } from "./drafts.js";

/** No session, message or place is known but what `owners` says. */
export const draftOwners = (
	owners: Pick<DraftOwners, "agents" | "workspaces"> & Partial<DraftOwners>,
): DraftOwners => ({
	sessionOf: () => undefined,
	startedOn: () => new Map(),
	holds: () => false,
	places: () => new Map(),
	...owners,
});
