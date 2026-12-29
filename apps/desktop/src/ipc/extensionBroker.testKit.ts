/** A whole one of what `ipc/extensionBroker.ts` declares, for the tests that make them. */

import type { BrokerExtension } from "./extensionBroker.js";

/** A whole `BrokerExtension`: a test names what its case is about. */
export const aBrokerExtension = (
	over: Pick<BrokerExtension, "manifest" | "approved"> &
		Partial<BrokerExtension>,
): BrokerExtension => ({
	repository: "o/ghost",
	tag: "v1",
	grants: [],
	directory: "/ext",
	secrets: {},
	...over,
});
