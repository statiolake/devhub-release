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
import { fakeOf } from "../../model/fake.testKit.js";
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
	url = "";
	getURL = () => this.url;
	zoom = 1;
	getZoomFactor = () => this.zoom;
	setZoomFactor = (factor: number) => {
		this.zoom = factor;
	};
	setWindowOpenHandler = () => undefined;
	loadURL = (_url: string) => Promise.resolve();
	stop = () => undefined;
	navigationHistory = {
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
			return page as never;
		},
		end: (contents: Electron.WebContents) => {
			(contents as unknown as FakeContents).close();
		},
		preferences: () => ({}),
	};
}

/** No file reaches a page in these tests. */
export const NO_FILES: BrowserFilePorts = {
	approve: () => Promise.reject(new Error("not in this test")),
	personChooses: () => undefined,
};

export function browser(
	given: {
		/** Where what is done is logged; nothing is to be, without it. */
		readonly audit?: AuditLog;
		/** The kept profile. */
		readonly full?: object;
		/** Each page as it is made. */
		readonly prepare?: (page: FakeContents) => void;
		readonly touched?: (tab: BrowserTab, agentId: AgentId) => void;
	} = {},
) {
	const state: { grants: readonly BrowserGrant[] } = { grants: ["private"] };
	const cleared: unknown[] = [];
	const full = given.full ?? { name: "full" };
	const made: number[] = [];
	const sessions = new Map<string, unknown>([["persist:w1", full]]);
	const impl: InstanceType<typeof WorkspaceBrowserImpl> =
		new WorkspaceBrowserImpl({
			clearSite: () => Promise.reject(new Error("not in this test")),
			workspaceId: aWorkspaceId("w1"),
			profile: {
				session: full as unknown as Electron.Session,
				partition: "persist:w1",
			},
			localProfile: (root) => {
				const session = {
					name: root,
					clearStorageData: () => {
						cleared.push(root);
						return Promise.resolve();
					},
					clearCache: () => Promise.resolve(),
				};
				sessions.set(root, session);
				return {
					session: session as unknown as Electron.Session,
					partition: root,
				};
			},
			incognitoProfile: (container) => {
				made.push(container);
				const session = {
					name: `secret-${String(container)}`,
					clearStorageData: () => {
						cleared.push(container);
						return Promise.resolve();
					},
					clearCache: () => Promise.resolve(),
				};
				const partition = `w1-secret-${String(container)}`;
				sessions.set(partition, session);
				return { session: session as unknown as Electron.Session, partition };
			},
			audit: given.audit ?? fakeOf("AuditLog", {}),
			pages: fakePages(
				(partition) => sessions.get(partition),
				[],
				given.prepare,
			),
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
			touched: given.touched ?? (() => undefined),
			operator: () => undefined,
			zoomFor: () => 1,
			zoomStep: () => undefined,
			files: NO_FILES,
			dialogs: { ask: () => () => undefined },
			handover: {
				questions: questionsFor().questions,
				agentName: (id) => id,
			},
		});
	return { impl, state, cleared, made, full };
}
