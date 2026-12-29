/** A whole one of what `main/pty/ptyServer.ts` declares, for the tests that make them. */

import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import type { PtySpec } from "./ptyServer.js";

/** A whole `PtySpec`: a test names what its case is about. */
export const aPtySpec = (over: Partial<PtySpec> = {}): PtySpec => ({
	id: aPageId("rstray001"),
	owner: { kind: "terminal" },
	workspaceId: aWorkspaceId("w"),
	root: "/",
	keepAfterExit: false,
	...over,
});
