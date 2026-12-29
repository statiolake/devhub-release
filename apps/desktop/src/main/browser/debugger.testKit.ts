/** A page's debugger as Electron hands it, already attached. */

import type { DebuggerMux } from "./debuggerMux.js";

type Attached = ConstructorParameters<typeof DebuggerMux>[0];

/** A page whose debugger answers with `sendCommand`; what it tells, `on` is asked to hear. */
export const attachedPage = (
	sendCommand: Attached["debugger"]["sendCommand"],
	on: (event: string, listener: unknown) => void = () => undefined,
): Attached => ({
	debugger: {
		attach: () => undefined,
		detach: () => undefined,
		isAttached: () => true,
		sendCommand,
		on,
	},
	isDestroyed: () => false,
});
