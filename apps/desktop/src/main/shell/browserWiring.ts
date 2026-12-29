/**
 * Where the Workspaces' browsers are put together (`docs/browser.md`,
 * `BrowserHost`), and handed over whole: over the window, which lays their
 * pages, the model, which has who operates which tab, and the notices. The
 * window is given their pages here, and the Orchestrator looks again when an
 * Agent asks the person to take a page over.
 */

import { SHOWING_A_BROWSER_TAB } from "./pagePublication.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import { type WorkspaceId } from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import { rootHere } from "../../model/machineId.js";
import { defaultGrants } from "../../model/grants.js";
import { BrowserHost } from "../browser/browserHost.js";
import type { Questions } from "../questions/questions.js";
import { runs } from "./lifecycle.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import type { Operations } from "./operations.js";
import type { PagesShown } from "./pagesShown.js";
import type { Panes } from "./panes.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import type { Projection } from "./projection.js";
import type { SettingsReader } from "./runningSettings.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { shellWindow } from "./shellWindow.js";

/** What the browsers are made of. */
export interface BrowserParts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	readonly settings: SettingsReader;
	readonly secrets: SecretsWiring;
	/** The one register of what the person is asked. */
	readonly questions: Questions;
	readonly coordinator: AppCoordinator;
	readonly operations: Operations;
	/** The Agents' grants are drawn from it. */
	readonly projection: Projection;
	/** The Agents the comments go to, and the Orchestrator. */
	readonly services: LateServices;
	readonly pagesShown: PagesShown;
	readonly panes: Panes;
	/** What the person closed, for the way back. */
	readonly recentlyClosed: Pick<RecentlyClosed, "rememberPages" | "webPages">;
	readonly notices: Notices;
}

export function wireBrowsers(parts: BrowserParts): BrowserHost {
	const {
		stateFolder,
		settings,
		secrets,
		questions,
		coordinator,
		operations,
		projection,
		services,
		pagesShown,
		panes,
		recentlyClosed,
		notices,
	} = parts;
	const browsers = new BrowserHost({
		userData: stateFolder,
		credentials: () => secrets.credentials,
		shell: () => {
			const shell = shellWindow();
			if (shell.window.isDestroyed()) return undefined;
			return {
				window: shell.window,
				contents: shell.window.webContents,
				document: shell.document,
				pageHost: (workspaceId) => shell.regions.of("pageHost", workspaceId),
				pageHostInstance: (id) => shell.regions.get(id, "pageHost"),
				mayMoveKeyboard: () => shell.mayMoveKeyboard(),
				giveDocumentKeys: () => {
					shell.giveDocumentKeys();
				},
				documentHasKeys: () => {
					shell.documentHasKeys();
				},
			};
		},
		showTab: (workspaceId, tab, focus) => {
			pagesShown
				.pageInPane(workspaceId, "browser", String(tab), focus)
				.catch((failure: unknown) => {
					// The tab closed before its turn came (a link's tab whose
					// page went to another app, `handOut`): nothing is left to
					// show, and its close put the next one in front.
					if (
						!browsers
							.tabPages(workspaceId)
							.some((one) => one.id === String(tab))
					)
						return;
					notices.sayFailure(SHOWING_A_BROWSER_TAB)(failure);
				});
		},
		showBeside: (workspaceId, tab, agentId) => {
			pagesShown
				.browserShownBeside(workspaceId, String(tab), agentId)
				.catch(notices.sayFailure(SHOWING_A_BROWSER_TAB));
		},
		tabsChanged: (workspaceId) => panes.browserTabsChanged(workspaceId),
		tabClosed: (workspaceId, page, label) => {
			recentlyClosed.rememberPages(workspaceId, [{ page, label }]);
		},
		closedPages: (workspaceId) => recentlyClosed.webPages(workspaceId),
		touched: (workspaceId, tab, agentId) => {
			operations.dispatchOwn({
				type: "page_touched",
				workspaceId: workspaceId,
				of: "browser",
				page: String(tab),
				agentId: agentId,
			});
		},
		handedOver: (workspaceId) => {
			operations.dispatchOwn({
				type: "pages_handed_over",
				workspaceId: workspaceId,
				of: "browser",
			});
		},
		operator: (workspaceId, tab) =>
			coordinator.model.toucherOf(workspaceId, "browser", String(tab)),
		defaultGrants: () =>
			defaultGrants(
				settings.config.browser.agent_access,
				settings.config.secrets.agent_access,
				settings.config.ssh.agent_access,
				settings.config.agents.agent_access,
			),
		sleepMinutes: () => settings.config.browser.sleep_minutes,
		grantsChanged: () => {
			projection.publish();
		},
		workspaceExists: (workspaceId) =>
			coordinator.model.workspace(workspaceId) !== undefined,
		agentName: (agentId) => coordinator.model.agentCalled(agentId),
		workspaceOfAgent: (agentId) =>
			coordinator.model.workspaceForAgent(agentId)?.id,
		workspaceFolder: (workspaceId) =>
			rootHere(coordinator.model.workspace(workspaceId)),
		questions,
		say: (notice) => {
			notices.report(notice);
		},
		unsay: (key) => {
			notices.resolve(key);
		},
		failed: (error, doing) => {
			notices.sayFailure("ブラウザの操作")(
				// `doing` is the browser's own word for it: with the cause.
				doing === undefined
					? error
					: new Error(`${doing}: ${failureText(error)}`),
			);
		},
		commentTarget: (workspaceId) => {
			const model = coordinator.model;
			const agentId = model.agentBeside(workspaceId);
			if (agentId === undefined) return undefined;
			return {
				agentId,
				name: model.agentLabel(agentId),
			};
		},
		deliverComments: (agentId, text, pictures, done) => {
			services.agents.adapter.queueInjection({
				agentId: agentId,
				text,
				origin: "browser-comments",
				pictures,
				settled: (outcome) => done(outcome.kind === "written"),
			});
		},
	});
	// An Agent's `browser ask` starting or ending is what a task's
	// `browser_handover` reflects: the orchestrator looks again then
	// (docs/orchestrator.md, "Handing the browser to the person").
	const asks = new Map<WorkspaceId, string | undefined>();
	browsers.onChanged((workspaceId, chrome) => {
		if (asks.get(workspaceId) === chrome.ask?.text) return;
		asks.set(workspaceId, chrome.ask?.text);
		services.orchestrator.observe();
	});
	runs({
		stopped: [
			{
				name: "the pictures of pages that are not kept",
				run: () => {
					browsers.quit();
				},
			},
		],
	});
	notices.fileSaid(browsers.refused);
	shellWindow().setPages(browsers.views);
	shellWindow().onDocumentRestarted(() => browsers.documentRestarted());
	return browsers;
}
