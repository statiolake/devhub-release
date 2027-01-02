import { AcpAdapter } from "./adapter.js";

type Options = ConstructorParameters<typeof AcpAdapter>[0];

/** The adapter of an ACP agent of `kind`, a new session in `/home/user/project` unless `over` says otherwise. */
export const acpAdapter = (
	kind: Options["kind"],
	over: Partial<Options> = {},
): AcpAdapter =>
	new AcpAdapter({
		clientVersion: "0.1.0",
		cwd: "/home/user/project",
		resumeSessionId: undefined,
		sideOf: undefined,
		kind,
		...over,
	});
