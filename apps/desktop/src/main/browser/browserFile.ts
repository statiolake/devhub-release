/**
 * `browser.json`: what of the Workspaces' browsers is kept across a restart —
 * the full-session tabs, what the person allowed each site for good, the
 * zoomed sites, the sites an Agent touched, and the comments waiting to be
 * sent. Nothing of a secret
 * container is ever in it (`docs/browser.md`).
 */

import { sameJson } from "../../model/jsonValue.js";
import { cutTo } from "../../model/cutText.js";
import {
	isBrowserTabId,
	type BrowserTabId,
	browserTabAfter,
} from "../../model/browserTabId.js";
import { workspaceIdWritten, type WorkspaceId } from "../../model/ids.js";
import { isRecord, stringsIn, listIn } from "../../model/record.js";
import type { KeptPermission } from "../../model/sitePermissions.js";
import { type NamingFile, namingFile } from "../storage/namedFiles.js";
import { Listeners } from "../../model/listeners.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readTrail, type BrowserTrail } from "../../model/browserTrail.js";
import {
	CAMERA_PERMISSION,
	MICROPHONE_PERMISSION,
} from "../../model/sitePermissions.js";
import { KeptFile } from "../storage/keptFile.js";
import {
	type LeaveOut,
	eachRead,
	JsonShapeRefused,
} from "../storage/jsonFile.js";
import { opensInTheBrowser } from "./addresses.js";
import {
	ofWorkspaces,
	commentPictures,
	keptComments,
	readComments,
	type BrowserComment,
} from "./comments.js";
import { keeps } from "../../model/browserContainer.js";
import { readKeptZoom, type KeptZoom } from "./zoom.js";
import {
	TOUCHED_SITES,
	type TouchedSite,
	type TouchedSites,
} from "./documentGuard.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import type { BrowserTab, KeptPage } from "./types.js";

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
	/** When `touchedSites` was found not to read (`TouchedSites.touchesUnread`). */
	touchesUnread?: number;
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
	readonly ids: readonly BrowserTabId[];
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

/** Each kept tab by itself, in order. */
export function keptPages({
	urls,
	ids,
	titles,
	trails,
}: KeptTabs): readonly (KeptPage & Pick<BrowserTab, "id">)[] {
	return urls.map((url, index) => ({
		url,
		id: ids[index]!,
		title: titles[index] ?? "",
		trail: trails[index] ?? undefined,
	}));
}

/** What of a browser's tabs is kept: its full-session pages, in order. A blank tab has none. */
export function keptTabs(
	tabs: readonly (KeptPage &
		Pick<BrowserTab, "id" | "container"> & { readonly front: boolean })[],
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

/** A `KeptTabs` read back from the file. */
function readKept(value: unknown): KeptTabs {
	const wrong = () =>
		new JsonShapeRefused("it is not the tabs' addresses and the one in front");
	if (!isRecord(value)) throw wrong();
	const { urls, ids, titles, trails, front } = value as {
		urls?: unknown;
		ids?: unknown;
		titles?: unknown;
		trails?: unknown;
		front?: unknown;
	};
	if (!Array.isArray(urls) || typeof front !== "number") throw wrong();
	// Each page with its id; one kept with none (or one already taken) is
	// given the next free one.
	const given = listIn(ids);
	const named = listIn(titles);
	const behind = listIn(trails);
	const taken = new Set<BrowserTabId>();
	const pages: {
		url: string;
		id: BrowserTabId | undefined;
		title: string;
		trail: BrowserTrail | null;
	}[] = [];
	urls.forEach((url, index) => {
		if (typeof url !== "string" || !opensInTheBrowser(url)) return;
		const title = named[index];
		const id = given[index];
		const usable = isBrowserTabId(id) && !taken.has(id);
		if (usable) taken.add(id);
		pages.push({
			url,
			id: usable ? id : undefined,
			title: typeof title === "string" ? title : "",
			trail: readTrail(behind[index]) ?? null,
		});
	});
	let last = Math.max(0, ...taken);
	return {
		urls: pages.map((page) => page.url),
		ids: pages.map((page) => page.id ?? browserTabAfter(last++)),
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

const EMPTY: Stored = {};

export class BrowserFile implements TouchedSites {
	private readonly listeners = new Listeners<() => void>();
	/** Written once in a while, whatever the changes since. */
	private readonly file: KeptFile<Stored>;

	private readonly path: string;

	/** How it read, for the pictures its comments name. */
	readonly read: NamingFile;

	constructor(userData: string) {
		this.path = join(userData, STATE_FILES.browser);
		const there = existsSync(this.path);
		this.file = new KeptFile<Stored>(this.path, {
			empty: EMPTY,
			decode: (value, leaveOut) => {
				try {
					return decodeStored(value, userData, leaveOut);
				} catch (error: unknown) {
					if (!(error instanceof TypeError)) throw error;
					throw new JsonShapeRefused(error.message);
				}
			},
			text: (stored) => `${JSON.stringify(stored, null, 2)}\n`,
			lost: `ブラウザのサイトの許可、残したタブ、ズーム、${TOUCHED_SITES}は空から始めます。どのサイトにも手を入れたかもしれないものとして、ログイン情報の入力は毎回確かめます`,
		});
		this.read = namingFile(this.path, there, this.refused);
		// Set aside whole: what it said of the sites went with it.
		if (this.refused !== undefined && this.file.value === EMPTY) {
			this.file.value = { touchesUnread: Date.now() };
			this.file.changedAtOnce();
		}
	}

	/** Why the file was set aside at start, never written over, for the person. */
	get refused(): FileSaid | undefined {
		return this.file.refused;
	}

	private get stored(): Stored {
		return this.file.value;
	}

	private change(stored: Stored): void {
		this.file.value = stored;
		this.file.changed();
	}

	/** The tabs a Workspace's browser had, to be made again. */
	tabs(workspaceId: WorkspaceId): KeptTabs | undefined {
		return this.stored.tabs?.[workspaceId];
	}

	keepTabs(workspaceId: WorkspaceId, kept: KeptTabs): void {
		if (sameJson(this.tabs(workspaceId), kept)) return;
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
	zoom(workspaceId: WorkspaceId, site: string): number | undefined {
		return this.stored.zoom?.[workspaceId]?.[site];
	}

	keepZoom(workspaceId: WorkspaceId, site: string, factor: number): void {
		const sites = { ...(this.stored.zoom?.[workspaceId] ?? {}) };
		if (factor === 1) delete sites[site];
		else sites[site] = factor;
		const zoom = { ...(this.stored.zoom ?? {}) };
		if (Object.keys(sites).length === 0) delete zoom[workspaceId];
		else zoom[workspaceId] = sites;
		this.change({ ...this.stored, zoom });
	}

	/** Each Workspace's comments waiting to be sent. */
	comments(): ReadonlyMap<WorkspaceId, readonly BrowserComment[]> {
		return new Map(
			Object.entries(this.stored.comments ?? {}).flatMap(([id, comments]) => {
				const workspaceId = workspaceIdWritten(id);
				return workspaceId === undefined ? [] : [[workspaceId, comments]];
			}),
		);
	}

	keepComments(all: Parameters<typeof keptComments>[0]): void {
		const kept = keptComments(all);
		if (sameJson(kept, this.stored.comments ?? {})) return;
		const { comments: _old, ...rest } = this.stored;
		this.change(
			Object.keys(kept).length === 0 ? rest : { ...rest, comments: kept },
		);
	}

	touchedSites(): Readonly<Record<string, TouchedSite>> {
		return this.stored.touchedSites ?? {};
	}

	touchesUnread(): number | undefined {
		return this.stored.touchesUnread;
	}

	touchesCleared(): void {
		const {
			touchedSites: _sites,
			touchesUnread: _unread,
			...rest
		} = this.stored;
		this.file.value = rest;
		this.file.changedAtOnce();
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
	workspaces(): ReadonlySet<WorkspaceId> {
		return new Set(
			[
				...Object.keys(this.stored.tabs ?? {}),
				...Object.keys(this.stored.zoom ?? {}),
			].flatMap((id) => workspaceIdWritten(id) ?? []),
		);
	}

	/** A Workspace closed: what was kept of its tabs, and its zoom, goes too. */
	forget(workspaceId: WorkspaceId): void {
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
	kept: object,
	leaveOut: LeaveOut,
): NonNullable<Stored["permissions"]> {
	return Object.fromEntries(
		eachRead(
			Object.entries(kept),
			leaveOut,
			([site]) => `${cutTo(site, 100)} の許可`,
			([site, given]: [string, unknown]) => {
				if (
					!isRecord(given) ||
					Object.values(given).some((one) => typeof one !== "boolean")
				)
					throw new JsonShapeRefused("it is not yes or no for each permission");
				const { media, ...answers } = given as Record<string, boolean>;
				return [
					site,
					media === undefined
						? answers
						: {
								[CAMERA_PERMISSION]: media,
								[MICROPHONE_PERMISSION]: media,
								...answers,
							},
				];
			},
		),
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
					origins: stringsIn(origins),
				},
			];
		}),
	);
}

/** What `browser.json` keeps, read: what is not kept any more is dropped, and what does not read is left out. */
function decodeStored(
	value: unknown,
	userData: string,
	leaveOut: LeaveOut,
): Stored {
	if (!isRecord(value)) throw new JsonShapeRefused("it is not an object");
	// Only what is kept: an old `agentsOn` is dropped, since Agents'
	// grants are per Agent and kept for the run only.
	const { permissions, tabs, zoom, comments, touchedSites, touchesUnread } =
		value as Readonly<Record<string, unknown>>;
	const bySite = (kept: unknown, what: string): object | undefined => {
		if (kept === undefined || isRecord(kept)) return kept;
		leaveOut(what, "it is not kept by site");
		return undefined;
	};
	const allowed = bySite(permissions, "サイトの許可");
	const touched = bySite(touchedSites, TOUCHED_SITES);
	const unread =
		typeof touchesUnread === "number"
			? touchesUnread
			: touchesUnread !== undefined || (touchedSites !== undefined && !touched)
				? Date.now()
				: undefined;
	const kept = ofWorkspaces(tabs, leaveOut, "残したタブ", readKept);
	const zoomed = readKeptZoom(
		Object.fromEntries(
			ofWorkspaces(zoom, leaveOut, "ズーム", (sites) => {
				if (!isRecord(sites))
					throw new JsonShapeRefused("it is not a factor for each site");
				return sites;
			}),
		),
	);
	const waiting = readComments(comments, commentPictures(userData), leaveOut);
	return {
		...(allowed === undefined
			? {}
			: { permissions: readPermissions(allowed, leaveOut) }),
		...(kept.length === 0 ? {} : { tabs: Object.fromEntries(kept) }),
		...(Object.keys(zoomed).length === 0 ? {} : { zoom: zoomed }),
		...(Object.keys(waiting).length === 0 ? {} : { comments: waiting }),
		...(touched === undefined ? {} : { touchedSites: readTouched(touched) }),
		...(unread === undefined ? {} : { touchesUnread: unread }),
	};
}
