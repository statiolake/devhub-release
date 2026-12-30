/**
 * Main's side of the UI part runner (`docs/extensions.md`, "The `ui` part
 * runner"): one sandboxed page for every `ui` part.
 *
 * One that dies takes its Workers with it: the broker restarts each part, whose
 * `part/runUi` makes the runner again here, charged to the runner's own
 * `RestartBudget`; past it every `part/runUi` is refused with why.
 */

import type { EventPort } from "../../ipc/eventPort.js";
import { partOf } from "../../ipc/extensionHost.js";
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
import { isBelow } from "../../model/pathWithin.js";
import { openSandboxedPage, type SandboxedPage } from "../sandboxedPage.js";

export const HANG_MS = 10_000;

export interface RunnerPage
	extends Pick<SandboxedPage, "loaded" | "onGone" | "close">,
		Partial<Pick<SandboxedPage, "holds">> {
	/** Its port is transferred. */
	run(start: UiPartStart, port: EventPort): void;
	/** The UI host went with their ports: no fault of the runner's. */
	endAll(reason: string): void;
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

	async run(start: UiPartStart, port: EventPort): Promise<void> {
		const page = this.#ensure();
		await page.loaded;
		if (this.#page !== page) {
			throw new Error(
				`the UI part runner went before ${partOf("ui", start.repository)} could start`,
			);
		}
		page.run(start, port);
	}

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
		this.#ports.log(`${message}; it is made again for the next ui part`);
	}
}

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
	if (!isBelow(main, directory)) {
		throw new Error(
			`${partOf("ui", extension.manifest.name)} names ${part.main}, outside its directory`,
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

/** `directory`: a test's, in place of the app's build. */
export function electronRunnerPage(directory?: string): RunnerPage {
	const page = openSandboxedPage(
		{ name: "uiRunner", csp: () => UI_RUNNER_CSP, label: "ui part runner" },
		"ui-runner",
		directory,
	);
	const post = (
		message: UiRunnerWindowMessage,
		ports: readonly EventPort[],
	): void => page.post(message, ports);
	return {
		...page,
		run: (start, port) => post({ devhubUiRunner: "part", start }, [port]),
		endAll: (reason) => post({ devhubUiRunner: "endAll", reason }, []),
	};
}
