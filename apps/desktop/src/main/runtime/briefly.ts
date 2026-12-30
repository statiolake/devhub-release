import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { PROBE_LIMITS } from "./remoteScript.js";

/** How a small script of DevHub's own is run where nobody stops it. */
export const briefly = (milliseconds: number) =>
	({
		deadline: OperationDeadline.in(milliseconds),
		cancel: new CancellationToken(),
		limits: PROBE_LIMITS,
	}) as const;
