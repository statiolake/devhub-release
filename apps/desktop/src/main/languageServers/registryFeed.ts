/**
 * Which mason-registry DevHub reads (`docs/decisions/editor-extensions.md`,
 * decision 21): its **latest release**, asked of GitHub at the first need, at
 * DevHub's start when the settings name a package, and every
 * `checkEveryMs` after, and kept on this machine so DevHub works offline
 * from the copy it has.
 *
 * - `<root>/registry/current.json` says which release is kept (`tag`), its
 *   `registry.json.zip`'s sha256 and when GitHub was last asked
 *   (`checkedAt`); the zip is `<root>/registry/<tag>.json.zip`.
 * - A check asks GitHub's REST API for the latest release's `tag_name`. A
 *   tag other than the kept one is fetched: its `checksums.txt`, then its
 *   `registry.json.zip`, which must hash to what `checksums.txt` states.
 *   Only then is it kept and read; the release before it is removed.
 * - A check that fails keeps the release DevHub has, and the failure is
 *   said in main's log. With nothing kept, the failure is the caller's: a
 *   package cannot be had without a registry, and that is said whole.
 *
 * The registry's data moving never updates an installed server: a server
 * with no `version` takes the lock's (`lock.ts`). The trust given to the
 * registry is that of its release (the master accepted it); a
 * package's own files stay checked by the lock.
 */

import { drawnLine } from "../../model/notice.js";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JsonShapeRefused, readJsonFileAsync } from "../storage/jsonFile.js";
import { replaceFile, writeFileAtomic } from "../../model/atomicFile.js";
import {
	download,
	githubAssetUrl,
	latestReleaseUrl,
	MASON_REGISTRY,
	notWhatWasPublished,
	type PackageFetcher,
} from "./fetch.js";
import { MasonRegistry } from "./registry.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";

/** Six hours: a registry release is cut on every push to it, several a day. */
export const REGISTRY_CHECK_MS = 6 * 60 * 60 * 1000;

/** What `<root>/registry/current.json` holds. */
export interface KeptRegistry {
	readonly tag: string;
	readonly sha256: string;
	/** When GitHub was last asked (ISO). */
	readonly checkedAt: string;
}

export interface RegistryFeedOptions {
	/** `<userData>/devhub/language-servers`: the feed keeps `registry/` in it. */
	readonly root: string;
	readonly fetcher: PackageFetcher;
	/** Default `REGISTRY_CHECK_MS`. */
	readonly checkEveryMs?: number;
	now(): Date;
	log(line: string): void;
}

/** The answer of a check. */
export interface RegistryCheck {
	readonly tag: string;
	/** The tag kept before, when it changed. */
	readonly was?: string;
}

const sha = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

function decodeKept(value: unknown): KeptRegistry {
	const record = value as Partial<KeptRegistry> | null;
	if (
		typeof record?.tag !== "string" ||
		typeof record.sha256 !== "string" ||
		typeof record.checkedAt !== "string"
	)
		throw new JsonShapeRefused("it does not say tag, sha256 and checkedAt");
	return record as KeptRegistry;
}

const API_HEADERS = {
	accept: "application/vnd.github+json",
	"x-github-api-version": "2022-11-28",
	"user-agent": "DevHub",
} as const;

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

	/**
	 * The registry: the one in memory, else the kept one (and a check in the
	 * background when it was last asked about `checkEveryMs` ago or more),
	 * else GitHub's latest, fetched now.
	 */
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

	/**
	 * The kept release, as `current.json` says; `undefined` with none. One that
	 * does not read is set aside and said: GitHub is asked again.
	 */
	async kept(): Promise<KeptRegistry | undefined> {
		const { value, refused } = await readJsonFileAsync(
			this.#currentPath,
			decodeKept,
			"mason-registry の最新のリリースを GitHub に尋ね直します",
		);
		if (refused !== undefined) this.#options.log(drawnLine(refused));
		return value;
	}

	async #load(): Promise<MasonRegistry> {
		const kept = await this.#keptIfReadable();
		if (kept !== undefined) {
			const path = this.#zipPath(kept.tag);
			const bytes = existsSync(path)
				? new Uint8Array(await readFile(path))
				: undefined;
			if (bytes !== undefined && sha(bytes) === kept.sha256) {
				this.#registry = MasonRegistry.fromZip(bytes, kept.tag);
				const age =
					this.#options.now().getTime() - new Date(kept.checkedAt).getTime();
				if (!(age < this.#every)) this.#checkInBackground();
				return this.#registry;
			}
			this.#options.log(
				`the kept mason-registry ${kept.tag} is ${bytes === undefined ? "missing" : "damaged"} (${path}), and GitHub is asked again`,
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
	 * Ask GitHub for the latest release and keep it when it is new. One check
	 * at a time: a second caller shares the first's.
	 */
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
			API_HEADERS,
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
			if (this.#registry?.tag !== tag) {
				const path = this.#zipPath(tag);
				const bytes = existsSync(path)
					? new Uint8Array(await readFile(path))
					: undefined;
				if (bytes !== undefined && sha(bytes) === kept.sha256)
					this.#registry = MasonRegistry.fromZip(bytes, tag);
			}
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
		const stated = sums
			.split("\n")
			.map((line) => /^([0-9a-f]{64})\s+\*?(\S+)\s*$/u.exec(line.trim()))
			.find((match) => match?.[2] === MASON_REGISTRY.asset)?.[1];
		if (stated === undefined) {
			throw new Error(
				`${repository} ${tag}'s ${MASON_REGISTRY.checksums} states no sha256 for ${MASON_REGISTRY.asset}`,
			);
		}
		const url = githubAssetUrl(repository, tag, MASON_REGISTRY.asset);
		const bytes = await download(fetcher, url);
		const actual = sha(bytes);
		if (actual !== stated) {
			throw notWhatWasPublished(
				url,
				`${url} hashes to ${actual}, and its release's ${MASON_REGISTRY.checksums} states ${stated}: it is refused`,
			);
		}
		const registry = MasonRegistry.fromZip(bytes, tag);
		await replaceFile(this.#zipPath(tag), (staged) => writeFile(staged, bytes));
		this.#record({ tag, sha256: actual, checkedAt });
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

	/** A check every `checkEveryMs` from now; each failure said. Idempotent. */
	start(): void {
		if (this.#timer !== undefined) return;
		this.#timer = setInterval(() => this.#checkInBackground(), this.#every);
		this.#timer.unref();
	}

	/** DevHub's start: the periodic checks, and one now, in the background. */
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

	/** `kept`, or none and said, when the file is there and could not be opened. */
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
		writeFileAtomic(this.#currentPath, `${JSON.stringify(record, null, 2)}\n`);
	}
}
