/**
 * The browsers with no window and no page, for the tests of what is a rule
 * rather than Chromium's: what needs a real page is `test/browser`.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
	defaultGrants,
	type BrowserGrant,
	type ProgramGrant,
} from "../../model/grants.js";
import { questionsFor } from "../questions/questions.testKit.js";
import type { Credentials } from "../secrets/credentials.js";
import { BrowserHost, type BrowserHostPorts } from "./browserHost.js";
import { BrowserControl } from "./control.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { RegionInstance } from "../shell/regionInstances.js";

/** A Workspace's browser's control, asking on `questions`. */
export function controlOf(
	questions: BrowserHostPorts["questions"] = questionsFor().questions,
): BrowserControl {
	return new BrowserControl(() => undefined, {
		workspaceId: aWorkspaceId("w1"),
		questions,
		agentName: (agentId) => `Agent ${agentId}`,
	});
}

/** The logins of a DevHub that keeps none, for a driver that fills none. */
export const noCredentials = fakeOf<Credentials>("Credentials", {
	forget: () => undefined,
});

/** `host` with `browser` as the one of the Workspace `id`. */
export const holding = (
	host: BrowserHost,
	browser: WorkspaceBrowserImpl,
	id = aWorkspaceId("w1"),
) => host["browsers"].set(id, browser);

export function hostFor(
	userData: string,
	options: {
		readonly told?: unknown[];
		readonly agents?: Readonly<Record<string, string>>;
		/** `[browser] agent_access` and `[secrets] agent_access` as they are now. */
		readonly settings?: {
			browser: readonly BrowserGrant[];
			programs: readonly ProgramGrant[];
		};
		readonly changed?: string[];
	} = {},
): BrowserHost {
	const told = options.told ?? [];
	const agents = options.agents ?? { a1: "w1" };
	const pages = new Map(
		["w1", "w2"].map((id) => [
			id,
			fakeOf<RegionInstance>("RegionInstance", {
				isDestroyed: () => false,
				tell: ({ channel }: { channel: string }, wire: unknown) =>
					told.push([channel, wire]),
			}),
		]),
	);
	return new BrowserHost({
		userData,
		shell: () => ({
			// No window to lay pages in: these tests make none.
			window: fakeOf<Electron.BrowserWindow>("BrowserWindow", {
				isDestroyed: () => true,
			}),
			// The document: told where pages are and what is over a page,
			// which these tests do not read.
			contents: fakeOf<Electron.WebContents>("WebContents", {
				isDestroyed: () => false,
				send: () => undefined,
			}),
			document: { isDestroyed: () => false, tell: () => undefined },
			// A page host's instance: what is sent to it, by its Workspace.
			pageHost: (id: string) => pages.get(id),
			pageHostInstance: () => {
				throw new Error("not in this test");
			},
			browserOnScreen: () => false,
			mayMoveKeyboard: () => false,
			giveDocumentKeys: () => undefined,
			documentHasKeys: () => undefined,
		}),
		showTab: () => undefined,
		showBeside: () => undefined,
		tabsChanged: () => Promise.resolve(),
		tabClosed: () => undefined,
		closedPages: () => [],
		workspaceExists: (id) => pages.has(id),
		agentName: () => "claude 1",
		workspaceOfAgent: (agentId) => aWorkspaceId(agents[agentId]),
		sleepMinutes: () => 0,
		defaultGrants: () =>
			defaultGrants(
				options.settings?.browser ?? [],
				options.settings?.programs ?? [],
				[],
				[],
			),
		grantsChanged: (agentId) => options.changed?.push(agentId),
		// No login is kept, and nobody hears what is said.
		credentials: () => noCredentials,
		say: () => undefined,
		unsay: () => undefined,
		commentTarget: () => undefined,
		deliverComments: () => {
			throw new Error("not in this test");
		},
		workspaceFolder: () => undefined,
		questions: questionsFor().questions,
		touched: () => undefined,
		handedOver: () => undefined,
		operator: () => undefined,
		failed: (error) => {
			throw error;
		},
	});
}

/** A Workspace's browser as far as the grants reach: its control. */
export function fakeBrowser(
	host: BrowserHost,
	workspaceId: WorkspaceId,
): BrowserControl {
	const control = controlOf(host["ports"].questions);
	host["browsers"].set(
		workspaceId,
		fakeOf<WorkspaceBrowserImpl>("WorkspaceBrowser", {
			control,
			tabs: () => [],
			activeTab: () => undefined,
			downloads: { all: () => [] },
			onTabAdded: () => () => undefined,
			onTabClosed: () => () => undefined,
			operated: () => new Map(),
			operatorOf: () => undefined,
			dialogs: { of: () => undefined, onOpened: () => () => undefined },
			audit: { record: () => undefined },
		}),
	);
	return control;
}
