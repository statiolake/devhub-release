/**
 * The page for a phone while DevHub runs (`docs/web-ui.md`): served by
 * `webServer.ts` while `[web] enabled` asks for it, stopped when it no longer
 * does, and started anew when `host` or `port` is another. The settings DevHub
 * runs on say which; the switch in Settings → Phone is one way to change them.
 *
 * What keeps it from starting is no failure of DevHub's: it is held, and
 * Settings → Phone says it (`webSignIn.ts`). Who is signed in is the same
 * whether the page is served or not, so turning it off signs nobody out.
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

/** The setting a page is served on another address by. */
const WEB_HOST: TomlPath = ["web", "host"];

export interface PhonePageOptions
	extends Omit<WebServerOptions, "addresses" | "build" | "port" | "recheckMs"> {
	readonly settings: Pick<RunningSettings, "config" | "leftOut" | "subscribe">;
	/** The machine's addresses now. */
	readonly interfaces?: typeof networkInterfaces;
}

/**
 * How often what tells nobody that it moved is looked at again: the machine's
 * addresses (Tailscale came up), an address tried once more, a sign-in that
 * ran out. Read only while a page listens (`pageStates.ts`).
 */
const LOOK_AGAIN_MS = 3_000;

/** What a server that runs cannot change: another of either is another server. */
type ServedOn = Pick<WebConfig, "host" | "port">;

export class PhonePage {
	readonly #options: PhonePageOptions;
	#running: { readonly on: ServedOn; readonly server: WebServer } | undefined;
	/** Why it is not served as the settings say. */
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
	 * The build of the page this DevHub is of. Read once, as DevHub starts: a
	 * page put in its place while this DevHub runs is the next one's.
	 */
	readonly #build: Promise<string>;

	constructor(options: PhonePageOptions) {
		this.#options = options;
		this.#build = builtPage(options.shellRoot).then(buildOf);
		// Why it could not be read is said when the page is to be served.
		inTurn(this.#turns, this, () => this.#build).catch(() => undefined);
	}

	/** Served as the settings say, from now on. Resolves once it is, or its problem is known. */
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

	/** Served no more, whatever the settings say. */
	close(): Promise<void> {
		this.#closed = true;
		clearInterval(this.#looking);
		return this.#follow();
	}

	/** What Settings → Phone is drawn from, once what was last set is done. */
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

	/** Served on `wanted` alone, or not at all. Never rejects. */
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
