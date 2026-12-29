/**
 * A Workspace's browser whose tabs' pages are stood in for: what its
 * containers are and may do is a rule; the real profiles are
 * `test/browser`'s.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { EventEmitter } from "node:events";
import { questionsFor } from "../questions/questions.testKit.js";
import type { BrowserGrant } from "../../model/grants.js";
import { fakeOf, fakesOf } from "../../model/fake.testKit.js";
import type { AuditLog } from "./audit.js";
import type { BrowserTab } from "./types.js";
import {
	WorkspaceBrowserImpl,
	type BrowserFilePorts,
} from "./workspaceBrowser.js";

export class FakeContents extends EventEmitter {
	destroyed = false;
	constructor(readonly session: unknown) {
		super();
	}
	isDestroyed = () => this.destroyed;
	readonly id = 7;
	isLoading = () => false;
	isLoadingMainFrame = () => false;
	/** None until a load commits. */
	url = "";
	getURL = () => this.url;
	zoom = 1;
	getZoomFactor = () => this.zoom;
	setZoomFactor = (factor: number) => {
		this.zoom = factor;
	};
	setWindowOpenHandler: (handler: (details: unknown) => unknown) => void = () =>
		undefined;
	loadURL = (_url: string) => Promise.resolve();
	stop = () => undefined;
	/** The histories it was given, its page loaded from each (Chromium's own loads it). */
	readonly restored: unknown[] = [];
	navigationHistory = {
		restore: (given: unknown) => {
			this.restored.push(given);
			return Promise.resolve();
		},
		clear: () => undefined,
		getActiveIndex: () => 0,
		getAllEntries: () => [],
		getEntryAtIndex: () => undefined,
		removeEntryAtIndex: () => undefined,
	};
	getTitle = () => "";
	isCurrentlyAudible = () => false;
	isBeingCaptured = () => false;
	isDevToolsOpened = () => false;
	mainFrame = { isDestroyed: () => false, framesInSubtree: [] };
	close = () => {
		this.destroyed = true;
	};
	debugger: object = { on: () => undefined, isAttached: () => false };
	ipc = new EventEmitter();
}

const PAGES = fakesOf<Electron.WebContents, FakeContents>("WebContents");

/** `page` as a browser is handed it, and the page behind a tab. */
export const pageMadeAs = (page: FakeContents) => PAGES.as(page);
export const fakePage = (tab: Pick<BrowserTab, "contents">) =>
	PAGES.of(tab.contents);

/** A profile's session, of what a test says it answers. */
export const aSession = (
	answers: Parameters<typeof fakeOf<Electron.Session>>[1] = {},
) => fakeOf<Electron.Session>("Session", answers);

/**
 * Where the tabs' pages are made (`tabViews.ts`), stood in for: a page in
 * the session of the partition main decided, `prepare`d first when a test
 * says how its loads go.
 */
export function fakePages(
	sessions: (partition: string) => unknown,
	made: FakeContents[] = [],
	prepare: (page: FakeContents) => void = () => undefined,
) {
	return {
		make: (partition: string) => {
			const page = new FakeContents(sessions(partition));
			prepare(page);
			made.push(page);
			return pageMadeAs(page);
		},
		end: (contents: Electron.WebContents) => {
			fakePage({ contents }).close();
		},
		preferences: () => ({}),
	};
}

/** No file reaches a page in these tests. */
export const NO_FILES: BrowserFilePorts = {
	approve: () => Promise.reject(new Error("not in this test")),
	personChooses: () => undefined,
};

/** What a Workspace's browser asks of the rest of DevHub: nothing is told, and nobody asks. */
export const quietBrowser = () =>
	({
		clearSite: () => Promise.reject(new Error("not in this test")),
		workspaceId: aWorkspaceId("w1"),
		audit: fakeOf("AuditLog", {}),
		targetUrl: () => undefined,
		changed: () => undefined,
		isOnScreen: () => true,
		onScreen: () => false,
		pageOnScreen: () => false,
		overlay: () => undefined,
		popupParent: () => undefined,
		external: () => undefined,
		keys: () => undefined,
		history: () => undefined,
		personInput: () => undefined,
		pressing: () => undefined,
		cameForward: () => undefined,
		touched: () => undefined,
		operator: () => undefined,
		zoomFor: () => 1,
		zoomStep: () => undefined,
		files: NO_FILES,
		dialogs: { ask: () => () => undefined },
		handover: {
			questions: questionsFor().questions,
			agentName: (id) => id,
		},
	}) satisfies Partial<ConstructorParameters<typeof WorkspaceBrowserImpl>[0]>;

export function browser(
	given: {
		/** Where what is done is logged; nothing is to be, without it. */
		readonly audit?: AuditLog;
		/** The kept profile. */
		readonly full?: Parameters<typeof aSession>[0];
		/** Each page as it is made. */
		readonly prepare?: (page: FakeContents) => void;
		readonly touched?: (tab: BrowserTab, agentId: AgentId) => void;
	} = {},
) {
	const state: { grants: readonly BrowserGrant[] } = { grants: ["private"] };
	const cleared: unknown[] = [];
	const full = aSession(given.full);
	const made: number[] = [];
	const sessions = new Map<string, unknown>([["persist:w1", full]]);
	const impl: InstanceType<typeof WorkspaceBrowserImpl> =
		new WorkspaceBrowserImpl({
			...quietBrowser(),
			profile: {
				session: full,
				partition: "persist:w1",
			},
			localProfile: (root) => {
				const session = aSession({
					clearStorageData: () => {
						cleared.push(root);
						return Promise.resolve();
					},
					clearCache: () => Promise.resolve(),
				});
				sessions.set(root, session);
				return {
					session,
					partition: root,
				};
			},
			incognitoProfile: (container) => {
				made.push(container);
				const session = aSession({
					clearStorageData: () => {
						cleared.push(container);
						return Promise.resolve();
					},
					clearCache: () => Promise.resolve(),
				});
				const partition = `w1-secret-${String(container)}`;
				sessions.set(partition, session);
				return { session, partition };
			},
			...(given.audit === undefined ? {} : { audit: given.audit }),
			pages: fakePages(
				(partition) => sessions.get(partition),
				[],
				given.prepare,
			),
			...(given.touched === undefined ? {} : { touched: given.touched }),
		});
	return { impl, state, cleared, made, full };
}

/** What a page's own open of `url` is told to its window-open handler; `from`: the page's address. */
export const openOf = (disposition: string, url: string, from = "") => ({
	url,
	disposition,
	features: "",
	frameName: "",
	referrer: { url: from, policy: "default" },
});
