/**
 * `browser.json`: what of the Workspaces' browsers is kept across a restart —
 * the full-session tabs, what the person allowed each site for good, the
 * zoomed sites, the sites an Agent touched, and the comments waiting to be
 * sent. Nothing of a secret
 * container is ever in it (`docs/browser.md`).
 */

import type { KeptPermission } from "../../model/sitePermissions.js";
import { type NamingFile, namingFile } from "../storage/namedFiles.js";
import { Listeners } from "../../model/listeners.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { join } from "node:path";
import { readTrail, type BrowserTrail } from "../../model/browserTrail.js";
import {
	CAMERA_PERMISSION,
	MICROPHONE_PERMISSION,
} from "../../model/sitePermissions.js";
import { KeptFile } from "../storage/keptFile.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import { opensInTheBrowser } from "./addresses.js";
import {
	commentPictures,
	keptComments,
	readComments,
	type BrowserComment,
} from "./comments.js";
import { keeps, type BrowserContainer } from "../../model/browserContainer.js";
import { readKeptZoom, type KeptZoom } from "./zoom.js";
import type { TouchedSite, TouchedSites } from "./documentGuard.js";
import { STATE_FILES } from "../storage/recordFiles.js";

interface Stored {
	permissions?: Record<string, Record<string, boolean>>;
	/** Each Workspace's full-session tabs, to open again after a restart (`KeptTabs`). */
	tabs?: Record<string, KeptTabs>;
	/**
	 * Each Workspace's zoomed sites in the full session (`zoom.ts`): DevHub's,
	 * per Workspace, never Chromium's zoom per host, which the one profile
	 * shares between them. A secret container's is never kept.
	 */
	zoom?: KeptZoom;
	/** Each Workspace's comments on pages, waiting to be sent (`comments.ts`): the full session's only. */
	comments?: Record<string, BrowserComment[]>;
	/** The sites an Agent touched in the full session (`SiteTouches`). */
	touchedSites?: Record<string, TouchedSite>;
}

/**
 * A Workspace's tabs as they are kept across a restart: the full-session
 * container's pages, in the strip's order, and which was in front. A secret
 * container's tab is never kept — nothing of a secret container is
 * (`docs/browser.md`). Made again in that Workspace's browser, and no
 * other's, the first time it is made, each tab not loaded until it is
 * shown or an Agent reaches it (`BrowserTab.unloaded`).
 */
export interface KeptTabs {
	readonly urls: readonly string[];
	/**
	 * Each one's tab id, by `urls`' order: it is made again with it, so a
	 * pane that showed it shows it again (`browserPages.ts`).
	 */
	readonly ids: readonly number[];
	/**
	 * Each one's title, by `urls`' order: the strip names a tab by it while
	 * it is not loaded. `""` when it had none (or the file kept none).
	 */
	readonly titles: readonly string[];
	/** Each one's Back and Forward, by `urls`' order; null when it had none. */
	readonly trails: readonly (BrowserTrail | null)[];
	/** The index in `urls` of the tab in front; -1 when that was a secret one. */
	readonly front: number;
}

/** What of a browser's tabs is kept: its full-session pages, in order. */
export function keptTabs(
	tabs: readonly {
		readonly id: number;
		readonly container: BrowserContainer;
		readonly url: string;
		readonly title: string;
		readonly trail?: BrowserTrail | undefined;
		readonly front: boolean;
	}[],
): KeptTabs {
	const kept = tabs.filter(
		(tab) => keeps(tab.container) && opensInTheBrowser(tab.url),
	);
	return {
		urls: kept.map((tab) => tab.url),
		ids: kept.map((tab) => tab.id),
		titles: kept.map((tab) => tab.title),
		trails: kept.map((tab) => tab.trail ?? null),
		front: kept.findIndex((tab) => tab.front),
	};
}

/** A `KeptTabs` read back from the file, or undefined for anything else. */
function readKept(value: unknown): KeptTabs | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { urls, ids, titles, trails, front } = value as {
		urls?: unknown;
		ids?: unknown;
		titles?: unknown;
		trails?: unknown;
		front?: unknown;
	};
	if (!Array.isArray(urls) || typeof front !== "number") return undefined;
	// Each page with its id; one kept with none (or one already taken) is
	// given the next free one.
	const given = Array.isArray(ids) ? ids : [];
	const named: unknown[] = Array.isArray(titles) ? titles : [];
	const behind: unknown[] = Array.isArray(trails) ? trails : [];
	const taken = new Set<number>();
	const pages: {
		url: string;
		id: number | undefined;
		title: string;
		trail: BrowserTrail | null;
	}[] = [];
	urls.forEach((url, index) => {
		if (typeof url !== "string" || !opensInTheBrowser(url)) return;
		const title = named[index];
		const id = given[index];
		const usable =
			typeof id === "number" &&
			Number.isSafeInteger(id) &&
			id > 0 &&
			!taken.has(id);
		if (usable) taken.add(id);
		pages.push({
			url,
			id: usable ? id : undefined,
			title: typeof title === "string" ? title : "",
			trail: readTrail(behind[index]) ?? null,
		});
	});
	let next = Math.max(0, ...taken) + 1;
	return {
		urls: pages.map((page) => page.url),
		ids: pages.map((page) => page.id ?? next++),
		titles: pages.map((page) => page.title),
		trails: pages.map((page) => page.trail),
		front: front < pages.length ? front : -1,
	};
}

/** What they said for good, seen and taken back. */
export type SitePermissions = Pick<
	BrowserFile,
	"permissions" | "forgetPermission" | "onPermissionsChanged"
>;

export class BrowserFile implements TouchedSites {
	private readonly listeners = new Listeners<() => void>();
	/** Written once in a while, whatever the changes since. */
	private readonly file: KeptFile<Stored>;

	private readonly path: string;

	constructor(userData: string) {
		this.path = join(userData, STATE_FILES.browser);
		this.file = new KeptFile<Stored>(this.path, {
			empty: {},
			decode: (value) => decodeStored(value, userData),
			text: (stored) => `${JSON.stringify(stored, null, 2)}\n`,
			lost: "ブラウザのサイトの許可、残したタブ、ズーム、エージェントが手を入れたサイトの記録は空から始めます",
		});
	}

	/** Why the file was set aside at start, never written over, for the person. */
	get refused(): FileSaid | undefined {
		return this.file.refused;
	}

	/** How it read, for the pictures its comments name. */
	get read(): NamingFile {
		return namingFile(this.path, this.refused);
	}

	private get stored(): Stored {
		return this.file.value;
	}

	private change(stored: Stored): void {
		this.file.value = stored;
		this.file.changed();
	}

	/** The tabs a Workspace's browser had, to be made again. */
	tabs(workspaceId: string): KeptTabs | undefined {
		return this.stored.tabs?.[workspaceId];
	}

	keepTabs(workspaceId: string, kept: KeptTabs): void {
		if (JSON.stringify(this.tabs(workspaceId)) === JSON.stringify(kept)) return;
		this.change({
			...this.stored,
			tabs: { ...(this.stored.tabs ?? {}), [workspaceId]: kept },
		});
	}

	/** What the person said for good of `site` and `permission`; undefined: nothing. */
	permission(site: string, permission: string): boolean | undefined {
		return this.stored.permissions?.[site]?.[permission];
	}

	keepPermission(site: string, permission: string, allowed: boolean): void {
		this.changePermissions(site, {
			...this.stored.permissions?.[site],
			[permission]: allowed,
		});
	}

	/** Every answer for good, by site. */
	permissions(): readonly KeptPermission[] {
		return Object.entries(this.stored.permissions ?? {}).flatMap(
			([site, answers]) =>
				Object.entries(answers).map(([permission, allowed]) => ({
					site,
					permission,
					allowed,
				})),
		);
	}

	/** Taken back: the site is asked about again. */
	forgetPermission(site: string, permission: string): void {
		const { [permission]: _gone, ...rest } =
			this.stored.permissions?.[site] ?? {};
		this.changePermissions(site, rest);
	}

	onPermissionsChanged(listener: () => void): () => void {
		return this.listeners.add(listener);
	}

	private changePermissions(
		site: string,
		answers: Readonly<Record<string, boolean>>,
	): void {
		const { [site]: _was, ...others } = this.stored.permissions ?? {};
		this.change({
			...this.stored,
			permissions:
				Object.keys(answers).length === 0
					? others
					: { ...others, [site]: answers },
		});
		this.listeners.tell();
	}

	/** The factor of `site` in a Workspace's full session; undefined: 1. */
	zoom(workspaceId: string, site: string): number | undefined {
		return this.stored.zoom?.[workspaceId]?.[site];
	}

	keepZoom(workspaceId: string, site: string, factor: number): void {
		const sites = { ...(this.stored.zoom?.[workspaceId] ?? {}) };
		if (factor === 1) delete sites[site];
		else sites[site] = factor;
		const zoom = { ...(this.stored.zoom ?? {}) };
		if (Object.keys(sites).length === 0) delete zoom[workspaceId];
		else zoom[workspaceId] = sites;
		this.change({ ...this.stored, zoom });
	}

	/** Each Workspace's comments waiting to be sent. */
	comments(): Readonly<Record<string, BrowserComment[]>> {
		return this.stored.comments ?? {};
	}

	keepComments(all: Parameters<typeof keptComments>[0]): void {
		const kept = keptComments(all);
		if (JSON.stringify(kept) === JSON.stringify(this.comments())) return;
		const { comments: _old, ...rest } = this.stored;
		this.change(
			Object.keys(kept).length === 0 ? rest : { ...rest, comments: kept },
		);
	}

	touchedSites(): Readonly<Record<string, TouchedSite>> {
		return this.stored.touchedSites ?? {};
	}

	keepTouchedSite(site: string, touched: TouchedSite | undefined): void {
		const { [site]: _was, ...others } = this.touchedSites();
		this.file.value = {
			...this.stored,
			touchedSites:
				touched === undefined ? others : { ...others, [site]: touched },
		};
		this.file.changedAtOnce();
	}

	/** The Workspaces with tabs or a zoom in it. */
	workspaces(): ReadonlySet<string> {
		return new Set([
			...Object.keys(this.stored.tabs ?? {}),
			...Object.keys(this.stored.zoom ?? {}),
		]);
	}

	/** A Workspace closed: what was kept of its tabs, and its zoom, goes too. */
	forget(workspaceId: string): void {
		if (!this.workspaces().has(workspaceId)) return;
		const tabs = { ...this.stored.tabs };
		delete tabs[workspaceId];
		const zoom = { ...this.stored.zoom };
		delete zoom[workspaceId];
		this.change({ ...this.stored, tabs, zoom });
	}
}

/** An answer kept of Chromium's `media` was of the camera and the microphone both. */
function readPermissions(
	kept: NonNullable<Stored["permissions"]>,
): NonNullable<Stored["permissions"]> {
	return Object.fromEntries(
		Object.entries(kept).map(([site, { media, ...answers }]) => [
			site,
			media === undefined
				? answers
				: {
						[CAMERA_PERMISSION]: media,
						[MICROPHONE_PERMISSION]: media,
						...answers,
					},
		]),
	);
}

/** A site whose touch does not read is a touched one still. */
function readTouched(kept: object): Record<string, TouchedSite> {
	return Object.fromEntries(
		Object.entries(kept).map(([site, touched]) => {
			const { what, at, origins } = (touched ?? {}) as Partial<TouchedSite>;
			return [
				site,
				{
					what: typeof what === "string" ? what : "?",
					at: typeof at === "number" ? at : 0,
					origins: Array.isArray(origins)
						? origins.filter((one) => typeof one === "string")
						: [],
				},
			];
		}),
	);
}

/** What `browser.json` keeps, read: what is not kept any more is dropped. */
function decodeStored(value: unknown, userData: string): Stored {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new JsonShapeRefused("it is not an object");
	try {
		// Only what is kept: an old `agentsOn` is dropped, since Agents'
		// grants are per Agent and kept for the run only.
		const { permissions, tabs, zoom, comments, touchedSites } = value as Stored;
		const kept: Record<string, KeptTabs> = {};
		for (const [workspaceId, one] of Object.entries(tabs ?? {})) {
			const read = readKept(one);
			if (read !== undefined) kept[workspaceId] = read;
		}
		const waiting = readComments(comments, commentPictures(userData));
		return {
			...(permissions === undefined
				? {}
				: { permissions: readPermissions(permissions) }),
			...(Object.keys(kept).length === 0 ? {} : { tabs: kept }),
			...(Object.keys(readKeptZoom(zoom)).length === 0
				? {}
				: { zoom: readKeptZoom(zoom) }),
			...(Object.keys(waiting).length === 0 ? {} : { comments: waiting }),
			...(touchedSites === undefined
				? {}
				: { touchedSites: readTouched(touchedSites) }),
		};
	} catch (error: unknown) {
		if (!(error instanceof TypeError)) throw error;
		throw new JsonShapeRefused(error.message);
	}
}
