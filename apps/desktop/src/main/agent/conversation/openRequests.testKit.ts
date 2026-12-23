import type { OpenRequests } from "./openRequests.js";

/**
 * What `requests` holds open. Read past its port: it also holds the
 * conversation's writer, which outlives the CLI the requests are of.
 */
export function heldOpen<Held>(requests: OpenRequests<Held>): unknown {
	return (
		requests as unknown as { readonly open: ReadonlyMap<string, unknown> }
	).open;
}
