/**
 * The page for a phone while DevHub runs, served as the settings say
 * (`docs/web-ui.md`, "Turning it on").
 *
 * What keeps it from starting is no failure of DevHub's: it is held, and
 * Settings → Phone says it (`webSignIn.ts`).
 */

import { PHONE_PAGE } from "../../model/settingsSections.js";
import { networkInterfaces } from "node:os";
import type { WebConfig } from "../../model/configTables/web.js";
import type { RunningSettings } from "../shell/runningSettings.js";
import { buildOf, builtPage } from "./pageBuild.js";
import { webAddresses } from "./webAddresses.js";
import {
	startWebServer,
	type WebServer,
	type WebServerOptions,
} from "./webServer.js";
import type { WebSignInState } from "./webSignIn.js";
import { failureReason } from "../failureReason.js";
import type { TomlPath } from "../../model/tomlPath.js";
import { isProblemAt } from "../../model/configError.js";
import { Listeners } from "../../model/listeners.js";
import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";

const WEB_HOST: TomlPath = ["web", "host"];

export interface PhonePageOptions
	extends Omit<WebServerOptions, "addresses" | "build" | "port" | "recheckMs"> {
	readonly settings: Pick<RunningSettings, "config" | "leftOut" | "subscribe">;
	readonly interfaces?: typeof networkInterfaces;
}

/**
 * How often what tells nobody that it moved is looked at again: the machine's
 * addresses (Tailscale came up), an address tried once more, a sign-in that ran
 * out.
 */
const LOOK_AGAIN_MS = 3_000;

/** What a server that runs cannot change: another of either is another server. */
type ServedOn = Pick<WebConfig, "host" | "port">;

export class PhonePage {
	readonly #options: PhonePageOptions;
	#running: { readonly on: ServedOn; readonly server: WebServer } | undefined;
	#problem: string | undefined;
	/**
	 * The turns, one after another: a server is stopped before the next one
	 * takes its port. The first is taken once the build is read.
	 */
	readonly #turns: Turns<this> = new Map();
	#closed = false;
	readonly #listeners = new Listeners<() => void>();
	#looking: ReturnType<typeof setInterval> | undefined;
	/**
	 * Read once, as DevHub starts (`docs/web-ui.md`, "When DevHub is another
	 * build").
	 */
	readonly #build: Promise<string>;

	constructor(options: PhonePageOptions) {
		this.#options = options;
		this.#build = builtPage(options.shellRoot).then(buildOf);
		// Why it could not be read is said when the page is to be served.
		inTurn(this.#turns, this, () => this.#build).catch(() => undefined);
	}

	/** Resolves once it is served as the settings say, or its problem is known. */
	start(): Promise<void> {
		this.#options.settings.subscribe({
			accepted: () => {
				void this.#follow();
			},
		});
		this.#options.sessions.onChanged(() => {
			this.#listeners.tell();
		});
		this.#looking = setInterval(() => {
			this.#listeners.tell();
		}, LOOK_AGAIN_MS);
		this.#looking.unref();
		return this.#follow();
	}

	/** Told when `state` is another, or may be. */
	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	close(): Promise<void> {
		this.#closed = true;
		clearInterval(this.#looking);
		return this.#follow();
	}

	/** Once what was last set is done. */
	async state(): Promise<WebSignInState> {
		await turnsOver(this.#turns, this);
		const { settings, sessions } = this.#options;
		const config = settings.config.web;
		const hostRefused = settings
			.leftOut()
			.find((one) => isProblemAt(one, WEB_HOST))?.hint;
		return {
			config,
			sessions,
			addresses: this.#addresses(config),
			...(hostRefused === undefined ? {} : { hostRefused }),
			...(this.#running === undefined
				? {}
				: { listening: this.#running.server.listening() }),
			...(this.#problem === undefined ? {} : { problem: this.#problem }),
		};
	}

	#addresses(on: Pick<WebConfig, "host">): string[] {
		return webAddresses(on, (this.#options.interfaces ?? networkInterfaces)());
	}

	/** A turn: each goes by the settings of its own moment, not of its asking. */
	#follow(): Promise<void> {
		const turn = inTurn(this.#turns, this, async () => {
			const { enabled, host, port } = this.#options.settings.config.web;
			const wanted =
				enabled && !this.#closed
					? { port, ...(host === undefined ? {} : { host }) }
					: undefined;
			const on = this.#running?.on;
			const same =
				on !== undefined &&
				on.host === wanted?.host &&
				on.port === wanted?.port;
			if (!same) await this.#serve(wanted);
		});
		// `state` waits for the turn, so whoever reads it now reads it after.
		this.#listeners.tell();
		return turn;
	}

	/** Never rejects. */
	async #serve(wanted: ServedOn | undefined): Promise<void> {
		const before = this.#running;
		this.#running = undefined;
		this.#problem = undefined;
		try {
			await before?.server.close();
			if (wanted === undefined) return;
			const server = await startWebServer({
				...this.#options,
				build: await this.#build,
				addresses: () => this.#addresses(wanted),
				port: wanted.port,
			});
			this.#running = { on: wanted, server };
		} catch (error) {
			this.#problem = `${PHONE_PAGE}を${wanted === undefined ? "停止" : "開始"}できませんでした: ${failureReason(error, "the page for a phone is not served as the settings say")}`;
		}
	}
}
