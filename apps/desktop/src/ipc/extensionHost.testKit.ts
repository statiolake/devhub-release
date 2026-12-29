/** A whole one of what `ipc/extensionHost.ts` declares, for the tests that make them. */

import type { HostIdentity } from "./extensionHost.js";

/** A whole `HostIdentity`: a test names what its case is about. */
export const aHostIdentity = (
	over: Partial<HostIdentity> = {},
): HostIdentity => ({
	roles: ["machine", "toolchain"],
	pid: 1,
	node: "v24",
	digest: "",
	...over,
});
