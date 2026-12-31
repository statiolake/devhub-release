/**
 * What the browsers' pages have the person asked, in their Workspace's pane: a
 * site's permission, a page's dialog, a link to another app (`docs/browser.md`,
 * "The questions of a browser pane").
 */

import type { BrowserHostPorts } from "./browserHost.js";
import type { CredentialAnswer } from "../../ipc/secretQuestions.js";
import type { PageId, WorkspaceId } from "../../model/ids.js";
import { answersOf } from "../../ipc/quickPick.js";
import { keeps } from "../../model/browserContainer.js";
import { failureText } from "../../model/failure.js";
import { ALLOW_ONCE } from "../../model/requestChoices.js";
import { sitePermissionWords } from "../../model/sitePermissions.js";
import {
	type BrowserPromptSubject,
	type BrowserPromptWire,
} from "../../ipc/pageHost.js";
import {
	type PersonQuestion,
	type QuestionRow,
	type Questions,
	typedAnswer,
	THE_PERSON,
	whyUnanswered,
	wordOf,
	type PutQuestion,
	DENY_ROW,
	ASKED_FOR,
} from "../questions/questions.js";
import { outsideLink } from "../../model/outsideLinks.js";
import { openOutside } from "../shell/systemHandoff.js";
import { ANSWERED_IN_PANE } from "./control.js";
import { OutsideQuestions, type OutsideAsker } from "./outsideQuestions.js";
import { dialogKindWords, dialogRows, type PageDialog } from "./pageDialogs.js";
import type { BrowserTab } from "./types.js";
import { Refusal } from "../../model/refusal.js";
import type { PlacedTab } from "./workspaceBrowser.js";
import type { BrowserAgentsPorts } from "./browserAgents.js";

export interface PageQuestionsPorts
	extends Pick<BrowserHostPorts, "agentName" | "failed" | "showTab"> {
	readonly questions: Pick<
		Questions,
		"put" | "standing" | "answer" | "withdraw"
	>;
	/** `undefined`: it is no tab's page. */
	tabOf(contents: Electron.WebContents): PlacedTab | undefined;
	/** They said it for good. */
	keepForGood(site: string, permission: string, allowed: boolean): void;
	/** One came or went. */
	readonly publish: BrowserAgentsPorts["publish"];
	readonly showFront: BrowserAgentsPorts["showFront"];
	/**
	 * Settles once the Workspace's browser has a tab, a blank one when it had
	 * none.
	 */
	ensureTab(workspaceId: WorkspaceId): Promise<void>;
}

type PermissionWord = "once" | "site" | "never" | "deny";

/** Those kept for the site. */
const FOR_GOOD = { site: true, never: false } as const;

/** 「いつも拒否」 is a second way on, kept for the site: the plain refusal is `deny`. */
const PERMISSION_ROWS: readonly QuestionRow<PermissionWord>[] = [
	{ word: "once", label: ALLOW_ONCE.label },
	{ word: "never", label: "このサイトではいつも拒否" },
	{ word: "site", label: "このサイトをいつも許可" },
	DENY_ROW,
];

/** `undefined`: no one was asked. */
interface PermissionAsked {
	readonly id?: string;
	readonly allowed: Promise<boolean>;
}

const heldAs = (permission: string, origin: string): string =>
	JSON.stringify([origin, permission]);

export class PageQuestions {
	private readonly outside = new OutsideQuestions();
	/** What was answered of a page as it is: gone once the page is left. */
	private readonly held = new WeakMap<
		Electron.WebContents,
		Map<string, boolean>
	>();
	/** By the page, the site and what it asks for. */
	private readonly permissions = new Map<
		string,
		ReturnType<PageQuestions["askPermission"]>
	>();

	constructor(private readonly ports: PageQuestionsPorts) {}

	/** `OutsideQuestions.personActed`. */
	personActed(): void {
		this.outside.personActed();
	}

	/** What its pages asked goes with it, answered by nobody. */
	withdraw(workspaceId: WorkspaceId): void {
		for (const prompt of this.prompts(workspaceId))
			this.ports.questions.withdraw(prompt.id, "gone");
	}

	/**
	 * The last pane that draws them was closed, which is the person's no to the
	 * page. A dialog of theirs is answered so, since its page waits on it; the
	 * rest are taken down, to be asked again when the page asks again. A dialog of
	 * an Agent's page stands: the Agent may answer it.
	 */
	paneClosed(workspaceId: WorkspaceId): void {
		for (const { id, rows, subject } of this.prompts(workspaceId)) {
			if (subject.kind !== "dialog")
				this.ports.questions.withdraw(id, "withdrawn");
			else if (subject.agent === undefined)
				this.ports.questions.answer(id, {
					// An alert has no refusal: its one answer closes it.
					word: (rows.find((row) => row.refuses === true) ?? rows[0]!).word,
				});
		}
	}

	/** Only of a question this pane draws, and no other the register holds. */
	answer(
		workspaceId: WorkspaceId,
		id: string,
		answer: Omit<CredentialAnswer, "remember">,
	): void {
		if (this.prompts(workspaceId).some((one) => one.id === id))
			this.ports.questions.answer(id, answer);
	}

	/** In the order asked: the first is on screen. */
	prompts(workspaceId: WorkspaceId): readonly BrowserPromptWire[] {
		return this.ports.questions
			.standing()
			.flatMap(({ id, rows, pane, workspaceId: where }) =>
				where !== workspaceId || pane === undefined || pane.kind === "ask"
					? []
					: [
							{
								id,
								rows: answersOf(rows),
								subject: pane,
							},
						],
			);
	}

	/**
	 * `what` is read by any Agent (`pane asks`), and the page may be a private one
	 * of the person's: it says what is asked, never of which site.
	 */
	private askInPane<W extends string>(
		workspaceId: WorkspaceId,
		asked: Pick<PersonQuestion<W>, "what" | "question" | "rows"> & {
			readonly who?: PersonQuestion["who"];
			readonly pane: BrowserPromptSubject;
		},
	): PutQuestion<W> {
		const { id, answer } = this.ports.questions.put<W>({
			who: { kind: "named", name: "ブラウザのページ" },
			workspaceId,
			about: { kind: "part", part: ASKED_FOR.browser },
			title: asked.what,
			cliRefusal: ANSWERED_IN_PANE,
			act: undefined,
			...asked,
		});
		this.ports.publish(workspaceId);
		return {
			id,
			answer: answer.finally(() => {
				this.ports.publish(workspaceId);
			}),
		};
	}

	/**
	 * A site asks for permissions it has no answer to yet, or to download `file`.
	 * A page that is no tab's is refused unasked. An answer for good is kept, and
	 * offered, only for a site (`origin` not empty) of the kept profile. `allowed`
	 * rejects, with why, when nobody answered.
	 *
	 * A page asks for one thing several times (each of its calls is a request of
	 * its own): while a question stands, the same page's same ask is that
	 * question, and any other answer holds until the page is left
	 * (`heldPermission`). Each file is a question of its own, and its answer that
	 * file's alone. A question goes with its page.
	 */
	askPermission(
		contents: Electron.WebContents,
		permissions: readonly string[],
		origin: string,
		file?: string,
	): PermissionAsked {
		const key = JSON.stringify([contents.id, origin, permissions]);
		const standing = file === undefined ? this.permissions.get(key) : undefined;
		if (standing !== undefined) return standing;
		const asked = this.putPermission(contents, permissions, origin, file);
		const { id } = asked;
		if (id === undefined) return asked;
		const gone = (): void => {
			this.ports.questions.withdraw(id, "gone");
		};
		contents.once("destroyed", gone);
		if (file === undefined) {
			contents.once("did-navigate", gone);
			this.permissions.set(key, asked);
		}
		const over = (): void => {
			contents.off("destroyed", gone);
			contents.off("did-navigate", gone);
			if (file === undefined) this.permissions.delete(key);
		};
		void asked.allowed.then(over, over);
		return asked;
	}

	/** Until the page is left. */
	heldPermission(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
	): boolean | undefined {
		return this.held.get(contents)?.get(heldAs(permission, origin));
	}

	private hold(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
		allowed: boolean,
	): void {
		let answers = this.held.get(contents);
		if (answers === undefined) {
			answers = new Map();
			this.held.set(contents, answers);
			contents.once("did-navigate", () => {
				this.held.delete(contents);
			});
		}
		answers.set(heldAs(permission, origin), allowed);
	}

	private putPermission(
		contents: Electron.WebContents,
		permissions: readonly string[],
		origin: string,
		file?: string,
	): PermissionAsked {
		const found = this.ports.tabOf(contents);
		if (found === undefined) return { allowed: Promise.resolve(false) };
		const { workspaceId } = found.browser;
		const keepable = origin !== "" && keeps(found.tab.container);
		const { id, answer } = this.askInPane<PermissionWord>(workspaceId, {
			what: `ページに${sitePermissionWords(permissions)}を許可する`,
			question: origin,
			rows: PERMISSION_ROWS.filter(
				({ word }) => keepable || !(word in FOR_GOOD),
			),
			pane: {
				kind: "permission",
				origin,
				permissions,
				...(file === undefined ? {} : { file }),
			},
		});
		return {
			id,
			allowed: answer.then((answered) => {
				if (answered.kind === "unanswered")
					throw new Refusal(whyUnanswered(answered));
				const word = wordOf(answered);
				const allowed = word === "once" || word === "site";
				for (const permission of permissions)
					if (word === "site" || word === "never")
						this.ports.keepForGood(origin, permission, FOR_GOOD[word]);
					else if (file === undefined)
						this.hold(contents, permission, origin, allowed);
				return allowed;
			}),
		};
	}

	/**
	 * Asked in the pane whosever page it is: the person may answer even while an
	 * Agent operates it. What is returned takes the question down.
	 */
	askDialog(
		workspaceId: WorkspaceId,
		tab: BrowserTab,
		{ id: _id, agentId, ...asks }: PageDialog,
		answer: (accept: boolean, text: string | undefined) => void,
	): () => void {
		const agent =
			agentId === undefined ? undefined : this.ports.agentName(agentId);
		const asked = this.askInPane(workspaceId, {
			what: `ページの${dialogKindWords(asks.type)}に答える`,
			question: asks.message,
			rows: dialogRows(asks.type),
			pane: {
				kind: "dialog",
				...asks,
				...(agent === undefined ? {} : { agent }),
			},
		});
		void asked.answer.then((answered) => {
			if (answered.kind !== "unanswered")
				answer(wordOf(answered) === "accept", typedAnswer(answered));
		});
		// The person's own page asks them: it comes forward, as a tab they
		// opened does. An Agent's waits where it is, for either of them.
		if (agentId === undefined) this.ports.showTab(workspaceId, tab.id, false);
		return () => {
			this.ports.questions.withdraw(asked.id, "withdrawn");
		};
	}

	/**
	 * A page the person follows asks to leave for another scheme. One an Agent
	 * follows is refused before it gets here (`WorkspaceBrowserImpl.handOut`).
	 */
	external(workspaceId: WorkspaceId, url: string, tabId: PageId): void {
		this.askExternal(workspaceId, url, "page", tabId).catch(
			(error: unknown) => {
				// Said, not hidden: the page's link was not asked.
				console.error(
					`[devhub] browser: a page's link to another app was not asked: ${failureText(error)}`,
				);
			},
		);
	}

	/**
	 * Ask the person, in `workspaceId`'s browser pane, whether to open `url` in
	 * the app its scheme names: the app opens here only, and from the yes. One
	 * that is never opened outside (`file:`, `data:`, DevHub's own) is refused,
	 * not asked.
	 *
	 * `by`: a page's link (`tab`, the tab whose page asked), or one clicked in
	 * DevHub. Whether it is a new question is `OutsideQuestions`' to say.
	 *
	 * A page's question is shown, never given the keys, since a page asks by
	 * itself; the person's own click in DevHub brings it forward with them
	 * (`docs/browser.md`, "The browser").
	 */
	async askExternal(
		workspaceId: WorkspaceId,
		url: string,
		by: OutsideAsker = "person",
		tabId?: PageId,
	): Promise<void> {
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Refusal(link.reason);
		const subject = {
			url,
			...(tabId === undefined ? {} : { from: { workspaceId, pageId: tabId } }),
		};
		const verdict = this.outside.ask(subject, workspaceId, by);
		if (verdict.kind === "answered") return;
		if (verdict.kind === "waiting") {
			if (by === "page") return;
			this.ports.publish(verdict.workspaceId);
			this.ports.showFront(verdict.workspaceId, true);
			return;
		}
		// Waiting already, so asking again while the pane is made is this
		// question.
		try {
			await this.ports.ensureTab(workspaceId);
		} catch (error) {
			this.outside.withdraw(subject);
			throw error;
		}
		const { answer } = this.askInPane(workspaceId, {
			...(by === "person" ? { who: THE_PERSON } : {}),
			what: `リンクを別のアプリで開く（${new URL(url).protocol}）`,
			question: url,
			rows: [
				{ word: "open", label: "開く" },
				{ word: "deny", label: "キャンセル", refuses: true },
			],
			pane: { kind: "external", url },
		});
		void answer.then((answered) => {
			if (answered.kind === "unanswered") {
				this.outside.withdraw(subject);
				return;
			}
			const open = wordOf(answered) === "open";
			this.outside.answer(subject, open);
			if (!open) return;
			openOutside(
				url,
				`the person's 開く (${by === "page" ? "a page's link" : "a link in DevHub"})`,
			).catch((error: unknown) => {
				this.ports.failed(error, "別のアプリのリンクを開く処理");
			});
		});
		this.ports.showFront(workspaceId, by === "person");
	}
}
