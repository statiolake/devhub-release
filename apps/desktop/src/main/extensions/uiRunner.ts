/**
 * The UI part runner (`docs/extensions.md`, "Hosts and the one RPC";
 * the `ui` part runner): main's side. The broker asks for a `ui` part (`part/runUi`); main
 * reads the part's bundle on this Mac, hands it and the part's port to the
 * runner's page, and only then connects the port's other end to the UI host
 * as that part (`HostPeer` `uiPart`, `hosts.ts`).
 *
 * **The runner** is one sandboxed page (`../sandboxedPage.ts`) for all the
 * parts, `out/ui-runner/` (`scripts/build-sandboxed-pages.mjs`) under
 * `UI_RUNNER_CSP`, each part a Worker of its own in it.
 *
 * **The restart rule.** A runner that dies takes its Workers with it: their
 * ports close, and the broker restarts each part (its own rule), whose
 * `part/runUi` makes the runner again here, charged to the runner's own
 * `RestartBudget` (`EXTENSION_RESTARTS`); past it the runner is `down` and every
 * `part/runUi` is refused with why.
 */

import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { partFormat } from "../../extensionHost/parts/format.js";
import { failureText } from "../../model/failure.js";
import {
	EXTENSION_RESTARTS,
	RestartBudget,
	spentInLog,
} from "../../model/restartBudget.js";
import {
	UI_RUNNER_CSP,
	type UiPartStart,
	type UiRunnerWindowMessage,
} from "../../extensionUiRunner/protocol.js";
import type { MeshPort } from "../extensionHosts/hosts.js";
import { isWithin } from "../../model/pathWithin.js";
import { openSandboxedPage } from "../sandboxedPage.js";

/** A Worker that has not answered a ping for this long is ended. */
export const HANG_MS = 10_000;

/** The runner's page, as `UiRunner` uses it. */
export interface RunnerPage {
	/** What the page lives by (Electron's view), held with it. */
	readonly holds?: unknown;
	/** Settles when the page has loaded (or could not be). */
	readonly loaded: Promise<void>;
	/** Start a part in a Worker of its own, its port transferred. */
	run(start: UiPartStart, port: MeshPort): void;
	/** End every Worker (the UI host went with their ports). */
	endAll(reason: string): void;
	/** Once, when the page's process is gone. */
	onGone(listener: (reason: string) => void): void;
	close(): void;
}

export interface UiRunnerPorts {
	open(): RunnerPage;
	now(): number;
	log(line: string): void;
}

export type UiRunnerState =
	| { readonly state: "stopped" }
	| { readonly state: "running" }
	| { readonly state: "down"; readonly reason: string };

export class UiRunner {
	readonly #ports: UiRunnerPorts;
	readonly #budget = new RestartBudget(EXTENSION_RESTARTS);
	#page: RunnerPage | undefined;
	#down: string | undefined;
	#disposed = false;

	constructor(ports: UiRunnerPorts) {
		this.#ports = ports;
	}

	get state(): UiRunnerState {
		if (this.#down !== undefined) return { state: "down", reason: this.#down };
		return { state: this.#page === undefined ? "stopped" : "running" };
	}

	/** Start `start` in a Worker with `port`, the runner made if need be. */
	async run(start: UiPartStart, port: MeshPort): Promise<void> {
		const page = this.#ensure();
		await page.loaded;
		if (this.#page !== page) {
			throw new Error(
				`the UI part runner went before the ui part of ${start.repository} could start`,
			);
		}
		page.run(start, port);
	}

	/** The UI host went: every Worker ends (not the runner's fault). */
	endAll(reason: string): void {
		this.#page?.endAll(reason);
	}

	dispose(): void {
		this.#disposed = true;
		const page = this.#page;
		this.#page = undefined;
		page?.close();
	}

	#ensure(): RunnerPage {
		if (this.#disposed) throw new Error("DevHub is quitting");
		if (this.#down !== undefined) {
			throw new Error(`the UI part runner is down: ${this.#down}`);
		}
		if (this.#page !== undefined) return this.#page;
		const page = this.#ports.open();
		this.#page = page;
		page.loaded.catch((failure: unknown) => {
			if (this.#page !== page) return;
			this.#gone(page, `could not load: ${failureText(failure)}`);
		});
		page.onGone((reason) => this.#gone(page, reason));
		return page;
	}

	#gone(page: RunnerPage, reason: string): void {
		if (this.#page !== page) return;
		this.#page = undefined;
		page.close();
		if (this.#disposed) return;
		const { again, rest } = this.#budget.died(
			this.#ports.now(),
			"",
			spentInLog,
		);
		const message = `the UI part runner ${reason}${rest}`;
		if (!again) {
			this.#down = message;
			this.#ports.log(message);
			return;
		}
		// Made again by the next part's start: the broker restarts each part.
		this.#ports.log(`${message}; it is made again for the next ui part`);
	}
}

/**
 * What main reads of a `ui` part to run it: its bundle, inside the
 * extension's directory on this Mac, and how Node would read it.
 */
export async function uiPartStart(
	extension: BrokerExtension,
	hangMs = HANG_MS,
): Promise<UiPartStart> {
	const part = extension.manifest.parts.ui;
	if (part === undefined) {
		throw new Error(`${extension.manifest.name} has no ui part`);
	}
	const directory = normalize(extension.directory);
	const main = normalize(join(directory, part.main));
	if (main === directory || !isWithin(main, directory)) {
		throw new Error(
			`the ui part of ${extension.manifest.name} names ${part.main}, outside its directory`,
		);
	}
	const source = await readFile(main, "utf8");
	return {
		repository: extension.repository,
		main,
		source,
		format: partFormat(main, directory, source),
		hangMs,
	};
}

// --- Electron ---------------------------------------------------------------

/** The runner's page in Electron, from `directory` (the app's build unless a test names one). */
export function electronRunnerPage(directory?: string): RunnerPage {
	const page = openSandboxedPage(
		{ name: "ui-runner", csp: () => UI_RUNNER_CSP, label: "ui part runner" },
		"ui-runner",
		directory,
	);
	const post = (
		message: UiRunnerWindowMessage,
		ports: readonly MeshPort[],
	): void => page.post(message, ports);
	return {
		...page,
		run: (start, port) => post({ devhubUiRunner: "part", start }, [port]),
		endAll: (reason) => post({ devhubUiRunner: "endAll", reason }, []),
	};
}
