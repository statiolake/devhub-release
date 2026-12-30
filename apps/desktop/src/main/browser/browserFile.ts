/**
 * `browser.json`: what of the Workspaces' browsers is kept across a restart.
 * Nothing of a secret container is ever in it (`docs/browser.md`).
 */

import { sameJson } from "../../model/jsonValue.js";
import { cutTo } from "../../model/cutText.js";
import {
	mintId,
	type PageId,
	type WorkspaceId,
	readId,
} from "../../model/ids.js";
import { isWhole } from "../../model/wholeNumber.js";
import { isRecord, stringsIn, listIn } from "../../model/record.js";
import {
	type KeptPermission,
	CAMERA_PERMISSION,
	MICROPHONE_PERMISSION,
} from "../../model/sitePermissions.js";
import { type NamingFile, namingFile } from "../storage/namedFiles.js";
import { Listeners } from "../../model/listeners.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readTrail } from "../../model/browserTrail.js";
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
import { jsonFileText } from "../../model/jsonFileText.js";

interface Stored {
	permissions?: Record<string, Record<string, boolean>>;
	/** By Workspace. */
	tabs?: Record<string, KeptTabs>;
	/** By Workspace, of the full session (`zoom.ts`). */
	zoom?: KeptZoom;
	/** By Workspace, waiting to be sent. */
	comments?: Record<string, BrowserComment[]>;
	/** By site. */
	touchedSites?: Record<string, TouchedSite>;
	/** When `touchedSites` was found not to read (`TouchedSites.touchesUnread`). */
	touchesUnread?: number;
}

/** A page of the full session. */
export interface KeptTab extends KeptPage, Pick<BrowserTab, "id" | "number"> {}

/**
 * Made again the first time their browser is, each not loaded until it is
 * shown or an Agent reaches it (`BrowserTab.unloaded`).
 */
export interface KeptTabs {
	/** In the strip's order. */
	readonly tabs: readonly KeptTab[];
	/** Absent: the tab in front was a secret one. */
	readonly frontId?: PageId;
}

/** A blank tab is not kept. */
export function keptTabs(
	tabs: readonly (KeptTab &
		Pick<BrowserTab, "container"> & { readonly front: boolean })[],
): KeptTabs {
	const kept = tabs.filter(
		(tab) => keeps(tab.container) && opensInTheBrowser(tab.url),
	);
	const front = kept.find((tab) => tab.front);
	return {
		tabs: kept.map(({ id, number, url, title, trail }) => ({
			id,
			number,
			url,
			title,
			...(trail === undefined ? {} : { trail }),
		})),
		...(front === undefined ? {} : { frontId: front.id }),
	};
}

const notTabs = () =>
	new JsonShapeRefused("it is not the tabs' addresses and the one in front");

function readKeptPage(of: Readonly<Record<string, unknown>>): KeptPage[] {
	const { url, title } = of;
	if (typeof url !== "string" || !opensInTheBrowser(url)) return [];
	const trail = readTrail(of["trail"]);
	return [
		{
			url,
			title: typeof title === "string" ? title : "",
			...(trail === undefined ? {} : { trail }),
		},
	];
}

/** Each with a number of its own: one that has none, or one taken, is given the next. */
function numbered(
	pages: readonly (KeptPage & {
		readonly id: PageId;
		readonly number: unknown;
	})[],
): readonly KeptTab[] {
	const taken = new Set<number>();
	const own = pages.map(({ number }) => {
		if (!isWhole(number, 1) || taken.has(number)) return undefined;
		taken.add(number);
		return number;
	});
	let last = Math.max(0, ...taken);
	return pages.map((page, at) => ({ ...page, number: own[at] ?? ++last }));
}

function readKept(value: unknown): KeptTabs {
	if (!isRecord(value)) throw notTabs();
	const { tabs, frontId } = value;
	if (!Array.isArray(tabs)) return readKeptByNumber(value);
	const read = numbered(
		tabs.filter(isRecord).flatMap((tab) =>
			readKeptPage(tab).map((page) => ({
				...page,
				id: readId<PageId>(tab["id"]) ?? mintId<PageId>(),
				number: tab["number"],
			})),
		),
	);
	const front = read.find(({ id }) => id === frontId);
	return { tabs: read, ...(front === undefined ? {} : { frontId: front.id }) };
}

/** As a DevHub that knew a tab by its number alone kept them: a list for each field. */
function readKeptByNumber(value: Readonly<Record<string, unknown>>): KeptTabs {
	const { urls, front } = value;
	if (!Array.isArray(urls) || typeof front !== "number") throw notTabs();
	const numbers = listIn(value["ids"]);
	const titles = listIn(value["titles"]);
	const trails = listIn(value["trails"]);
	let frontId: PageId | undefined;
	const tabs = numbered(
		urls.flatMap((url: unknown, at) =>
			readKeptPage({ url, title: titles[at], trail: trails[at] }).map(
				(page) => {
					const id = mintId<PageId>();
					if (at === front) frontId = id;
					return { ...page, id, number: numbers[at] };
				},
			),
		),
	);
	return { tabs, ...(frontId === undefined ? {} : { frontId }) };
}

export type SitePermissions = Pick<
	BrowserFile,
	"permissions" | "forgetPermission" | "onPermissionsChanged"
>;

const EMPTY: Stored = {};

export class BrowserFile implements TouchedSites {
	private readonly listeners = new Listeners<() => void>();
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
			text: jsonFileText,
			lost: `ブラウザのサイトの許可、残したタブ、ズーム、${TOUCHED_SITES}は空から始めます。どのサイトにも手を入れたかもしれないものとして、ログイン情報の入力は毎回確かめます`,
		});
		this.read = namingFile(this.path, there, this.refused);
		// The ids are said in the state's file, so they are kept as they are given.
		if (Object.keys(this.stored.tabs ?? {}).length > 0)
			this.file.changedAtOnce();
		// Set aside whole: what it said of the sites went with it.
		if (this.refused !== undefined && this.file.value === EMPTY) {
			this.file.value = { touchesUnread: Date.now() };
			this.file.changedAtOnce();
		}
	}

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

	/** What the person said for good; undefined: nothing. */
	permission(site: string, permission: string): boolean | undefined {
		return this.stored.permissions?.[site]?.[permission];
	}

	keepPermission(site: string, permission: string, allowed: boolean): void {
		this.changePermissions(site, {
			...this.stored.permissions?.[site],
			[permission]: allowed,
		});
	}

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

	/** The site is asked about again. */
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

	/** In the full session; undefined: 1. */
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

	comments(): ReadonlyMap<WorkspaceId, readonly BrowserComment[]> {
		return new Map(
			Object.entries(this.stored.comments ?? {}).flatMap(([id, comments]) => {
				const workspaceId = readId<WorkspaceId>(id);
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
			].flatMap((id) => readId<WorkspaceId>(id) ?? []),
		);
	}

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

function decodeStored(
	value: unknown,
	userData: string,
	leaveOut: LeaveOut,
): Stored {
	if (!isRecord(value)) throw new JsonShapeRefused("it is not an object");
	// Only what is kept: whatever else the file holds is dropped. An Agent's
	// grant is never read from it: grants last the run only.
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
