/**
 * How a machine is said to stand, in the order it is told: what whoever
 * listens (`connectivity.ts`, `tailscaleCheck.ts`) reads of it each time.
 */

import { onMachineSilenceChanged, onRuntimeConnected } from "./connectivity.js";
import type { SshRuntime } from "./ssh.js";
import { onTailscaleSignInChanged } from "./tailscaleCheck.js";

/**
 * Each thing told of `runtime` from now, once however often in a row: what
 * its silence is about or `answers`, `connected`, and its sign-in's kind.
 */
export function standsOf(runtime: SshRuntime): {
	readonly told: readonly string[];
	readonly stop: () => void;
} {
	const told: string[] = [];
	const hear = (what: () => string) => (id: string) => {
		if (id === runtime.id && told.at(-1) !== what()) told.push(what());
	};
	const stops = [
		onMachineSilenceChanged(hear(() => runtime.silence()?.doing ?? "answers")),
		onRuntimeConnected(hear(() => "connected")),
		onTailscaleSignInChanged(
			hear(() => `signing in: ${runtime.tailscaleSignIn()?.kind ?? "over"}`),
		),
	];
	return {
		told,
		stop: () => {
			for (const stop of stops) stop();
		},
	};
}
