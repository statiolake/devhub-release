/**
 * Which mason-registry DevHub reads (`docs/language-servers.md`, "The
 * registry").
 */
import { sha256Sums } from "../../model/sha256Sums.js";
import { GITHUB_API_HEADERS } from "../shell/githubHttp.js";
import { drawnLine } from "../../model/notice.js";
import { existsSync, readdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readJsonFileAsync } from "../storage/jsonFile.js";
import { replaceFile, writeFileAtomic } from "../../model/atomicFile.js";
import {
	download,
	downloadPublished,
	githubAssetUrl,
	keptDownload,
	latestReleaseUrl,
	MASON_REGISTRY,
	type PackageFetcher,
} from "./fetch.js";
import { MasonRegistry } from "./registry.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { HOUR_MS } from "../../model/clock.js";
import { jsonFileText } from "../../model/jsonFileText.js";
import { record, text } from "../../model/stateReading.js";

/** How old the kept one may be: a registry release is cut on every push to it, several a day. */
export const REGISTRY_CHECK_MS = 6 * HOUR_MS;

const keptRegistry = record({
	tag: text,
	sha256: text,
	/** When GitHub was last asked (ISO). */
	checkedAt: text,
});
export type KeptRegistry = ReturnType<typeof keptRegistry>;

export interface RegistryFeedOptions {
	/** `<userData>/devhub/language-servers`: the feed keeps `registry/` in it. */
	readonly root: string;
	readonly fetcher: PackageFetcher;
	/** Default `REGISTRY_CHECK_MS`. */
	readonly checkEveryMs?: number;
	now(): Date;
	log(line: string): void;
}

export interface RegistryCheck {
	readonly tag: string;
	/** The tag kept before, when it changed. */
	readonly was?: string;
}

export class RegistryFeed {
	readonly #options: RegistryFeedOptions;
	readonly #directory: string;
	#registry: MasonRegistry | undefined;
	#loading: Promise<MasonRegistry> | undefined;
	#checking: Promise<RegistryCheck> | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(options: RegistryFeedOptions) {
		this.#options = options;
		this.#directory = join(options.root, "registry");
	}

	get #every(): number {
		return this.#options.checkEveryMs ?? REGISTRY_CHECK_MS;
	}

	current(): Promise<MasonRegistry> {
		if (this.#registry !== undefined) return Promise.resolve(this.#registry);
		this.#loading ??= this.#load();
		this.#loading.catch(() => {
			this.#loading = undefined;
		});
		return this.#loading;
	}

	get #currentPath(): string {
		return join(this.#directory, "current.json");
	}

	async kept(): Promise<KeptRegistry | undefined> {
		const { value, refused } = await readJsonFileAsync(
			this.#currentPath,
			(value) => keptRegistry("", value),
			"mason-registry の最新のリリースを GitHub に尋ね直します",
		);
		if (refused !== undefined) this.#options.log(drawnLine(refused));
		return value;
	}

	async #load(): Promise<MasonRegistry> {
		const kept = await this.#keptIfReadable();
		if (kept !== undefined) {
			if ((await this.#takeKept(kept)) && this.#registry !== undefined) {
				const age =
					this.#options.now().getTime() - new Date(kept.checkedAt).getTime();
				if (!(age < this.#every)) this.#checkInBackground();
				return this.#registry;
			}
			const path = this.#zipPath(kept.tag);
			this.#options.log(
				`the kept mason-registry ${kept.tag} is ${existsSync(path) ? "damaged" : "missing"} (${path}), and GitHub is asked again`,
			);
		}
		try {
			await this.check();
		} catch (failure: unknown) {
			const { message, shown } = reasonOf(failure);
			throw new Refusal(
				`DevHub has no copy of mason-registry and could not fetch one: ${message}`,
				`パッケージの一覧（mason-registry）を取得できませんでした。${shown}`,
				{ cause: failure },
			);
		}
		if (this.#registry === undefined)
			throw new Error("mason-registry was checked and none was kept");
		return this.#registry;
	}

	/**
	 * Whether the kept release's file was there and undamaged; it is the registry
	 * then.
	 */
	async #takeKept({ tag, sha256 }: KeptRegistry): Promise<boolean> {
		const path = this.#zipPath(tag);
		const bytes = await keptDownload(path, sha256);
		if (bytes === undefined) return false;
		this.#registry = MasonRegistry.fromZip(bytes, tag);
		return true;
	}

	check(): Promise<RegistryCheck> {
		this.#checking ??= this.#check().finally(() => {
			this.#checking = undefined;
		});
		return this.#checking;
	}

	async #check(): Promise<RegistryCheck> {
		const { fetcher, now, log } = this.#options;
		const repository = MASON_REGISTRY.repository;
		const answer = await download(
			fetcher,
			latestReleaseUrl(repository),
			GITHUB_API_HEADERS,
		);
		let tag: unknown;
		try {
			tag = (
				JSON.parse(new TextDecoder().decode(answer)) as { tag_name?: unknown }
			).tag_name;
		} catch {
			tag = undefined;
		}
		if (typeof tag !== "string" || tag === "" || /[/\\]|^\./u.test(tag)) {
			throw new Error(
				`GitHub's latest release of ${repository} names no tag DevHub reads`,
			);
		}
		const kept = await this.#keptIfReadable();
		const checkedAt = now().toISOString();
		if (kept?.tag === tag) {
			if (this.#registry?.tag !== tag) await this.#takeKept(kept);
			if (this.#registry?.tag === tag) {
				this.#record({ ...kept, checkedAt });
				return { tag };
			}
		}
		const sums = new TextDecoder().decode(
			await download(
				fetcher,
				githubAssetUrl(repository, tag, MASON_REGISTRY.checksums),
			),
		);
		const stated = sha256Sums(sums).get(MASON_REGISTRY.asset);
		if (stated === undefined) {
			throw new Error(
				`${repository} ${tag}'s ${MASON_REGISTRY.checksums} states no sha256 for ${MASON_REGISTRY.asset}`,
			);
		}
		const url = githubAssetUrl(repository, tag, MASON_REGISTRY.asset);
		const bytes = await downloadPublished(
			fetcher,
			{ url, sha256: stated },
			(actual) =>
				`${url} hashes to ${actual}, and its release's ${MASON_REGISTRY.checksums} states ${stated}: it is refused`,
		);
		const registry = MasonRegistry.fromZip(bytes, tag);
		await replaceFile(this.#zipPath(tag), (staged) => writeFile(staged, bytes));
		this.#record({ tag, sha256: stated, checkedAt });
		const was = this.#registry?.tag ?? kept?.tag;
		this.#registry = registry;
		for (const name of readdirSync(this.#directory)) {
			if (name.endsWith(".json.zip") && name !== `${tag}.json.zip`)
				await rm(join(this.#directory, name), { force: true });
		}
		if (was !== tag)
			log(
				was === undefined
					? `mason-registry ${tag} is kept`
					: `mason-registry is now ${tag} (it was ${was})`,
			);
		return was === undefined || was === tag ? { tag } : { tag, was };
	}

	start(): void {
		if (this.#timer !== undefined) return;
		this.#timer = setInterval(() => this.#checkInBackground(), this.#every);
		this.#timer.unref();
	}

	startNow(): void {
		this.start();
		this.#checkInBackground();
	}

	stop(): void {
		if (this.#timer !== undefined) clearInterval(this.#timer);
		this.#timer = undefined;
	}

	#checkInBackground(): void {
		this.check().catch((failure: unknown) => {
			const tag = this.#registry?.tag;
			this.#options.log(
				`DevHub could not ask GitHub for mason-registry's latest release${tag === undefined ? "" : `, and keeps ${tag}`}: ${failureText(failure)}`,
			);
		});
	}

	#zipPath(tag: string): string {
		return join(this.#directory, `${tag}.json.zip`);
	}

	async #keptIfReadable(): Promise<KeptRegistry | undefined> {
		try {
			return await this.kept();
		} catch (failure: unknown) {
			this.#options.log(
				`the kept mason-registry is not read, and GitHub is asked again: ${failureText(failure)}`,
			);
			return undefined;
		}
	}

	#record(record: KeptRegistry): void {
		writeFileAtomic(this.#currentPath, jsonFileText(record));
	}
}
