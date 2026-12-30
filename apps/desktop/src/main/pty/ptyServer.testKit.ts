import { aPtyId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { PtySnapshot, PtySpec } from "./ptyServer.js";

/** A terminal's: a test names what its case is about. */
export const aPtySpec = (over: Partial<PtySpec> = {}): PtySpec => ({
	id: aPtyId("rstray001"),
	owner: { kind: "terminal" },
	workspaceId: aWorkspaceId("w"),
	root: "/",
	keepAfterExit: false,
	...over,
});

/** A shell at its prompt. */
export const aPtySnapshot = (over: Partial<PtySnapshot> = {}): PtySnapshot => ({
	cols: 80,
	rows: 24,
	vt: new TextEncoder().encode("$ "),
	facts: { title: "", command: "sh", cwd: "/ws" },
	alternate: false,
	history: 0,
	historyLimit: 2000,
	...over,
});
