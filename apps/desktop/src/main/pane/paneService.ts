/**
 * `pane` and `term` run (`docs/decisions/layout.md`, step 1): one line —
 * from the `:` command line, a key binding or `devhub --tell` — read
 * against the declarations (`model/paneCommands.ts`), its panes found,
 * whether its caller may do it decided, and done through the narrow port
 * (`ports.ts`) that holds the processes.
 *
 * Who may do what. The person may do anything. An Agent, or a program
 * DevHub did not start, may do anything to a pane it opened (its own) or
 * one the person let it have (`pane share`, or "this pane" to a question);
 * in the person's other panes it may look (`pane list`, `term capture`,
 * `term wait`), type text that is only text, and press keys that only
 * edit or move (characters, arrows, Backspace, Tab, Esc). What would run,
 * stop or take something there — Return or another control key, a
 * signal, closing, moving or sizing the pane — is asked of the person,
 * in the window and through `pane asks` / `pane answer`; no answer
 * within `ASK_TIMEOUT_MS` is no.
 *
 * It guards against a mistake, not an adversary: the processes the
 * Agents run can still reach the terminal by other means until a later
 * step takes those away.
 */

import {
	DIRECTIONS,
	type AskAnswer,
	type CloseScope,
	type Direction,
	type NewPage,
	type PaneCommandName,
	type PaneRequest,
	type PaneSelector,
	type SizeSpec,
	paneDeclaration,
	paneRequest,
	paneWhere,
	workspaceOf,
} from "../../model/paneCommands.js";
import { posix } from "node:path";
import {
	OWNED,
	swapPartner,
	type MoveTo,
	type PageKind,
	type WorkspaceLayout,
	allowed,
} from "../../model/layoutTree.js";
import {
	helpText,
	readArgs,
	type Invocation,
} from "../../model/commandLine.js";
import { keyParts, parseKeys } from "../../model/vimKeys.js";
import {
	findWorkspace,
	type NamedWorkspace,
} from "../../model/workspaceNames.js";
import type { PaneOwners } from "./owners.js";
import { type TerminalAccess } from "../../model/terminalModes.js";
import {
	terminalAccessLabel,
	terminalAccessOf,
	terminalOffRefusal,
} from "../../model/terminalModes.js";
import {
	EndRefused,
	endLosses,
	type KeyStroke,
	type NewTerminal,
	type Pane,
	type PaneContext,
	type PaneLayout,
	type PaneProgram,
	type PaneSize,
	type PaneWhat,
	type Variant,
	variantWord,
} from "./ports.js";
import type { SessionRowWire } from "../../ipc/contract.js";
import type { PtyServer } from "../pty/ptyServer.js";

/** Who asks: the person, an Agent, or a program DevHub did not start. */
export type PaneActor =
	| { readonly kind: "person" }
	| { readonly kind: "agent"; readonly agentId: string }
	| { readonly kind: "external"; readonly label: string };

export interface PaneCaller {
	readonly actor: PaneActor;
	/** The machine the asking command runs on, when it said. */
	readonly machine?: string;
	/** The Workspace it runs in, when it runs in one. */
	readonly workspaceId?: string;
	/**
	 * The asking command's controlling terminal, on `machine`: the pane
	 * whose PTY's terminal it is, is `self`.
	 */
	readonly selfTty?: string;
	/**
	 * The folder the asking command ran in, on `machine`: a new terminal
	 * starts there unless `--cwd` says, and a relative `--cwd` is read
	 * against it.
	 */
	readonly cwd?: string;
	/** Text piped in, for a `-` in the words. */
	readonly stdin?: string;
	/** The asking command went away: what it waits for is withdrawn. */
	readonly gone?: AbortSignal;
	/**
	 * The person's own hand in the window (a key, a `:` line, the
	 * Editor's window commands, a press on the tree's UI): a pane asked
	 * for in a locked tab is refused, where one asked for on another's
	 * behalf (an Agent, the CLI, an extension) is made in an ordinary tab;
	 * and a close its kind refuses is the person's intent, so it becomes
	 * the question (close anyway / cancel) where on another's behalf it is
	 * refused unless forced (`closePanes`).
	 */
	readonly own?: boolean;
}

export interface PaneAnswer {
	readonly message: string;
	readonly data: unknown;
	/**
	 * Whether `message` is what was asked for (`--help`, `pane list`, `pane
	 * asks`, `term capture`, what a `term wait` waited for, `term run`'s
	 * output or its tab), which a person's `:` line or key shows; else it
	 * only says that the change was made, which the person sees on screen,
	 * so it is said to a caller that cannot see (the CLI, an Agent) and to
	 * nobody else.
	 */
	readonly output: boolean;
	/**
	 * The person was asked and chose nothing (Escape, a click outside, the
	 * row that keeps things as they are): nothing was done, and that is
	 * their answer, not a failure. No caller reports it as one; one that
	 * cannot see the window (the CLI) says `message` to whoever ran it.
	 */
	readonly declined?: true;
}

/**
 * The person's own "no" to a question of the service's, on its way out of
 * the request it was asked in: `PaneService.run` is the one place it ends,
 * as the answer's `declined`.
 */
/** One question of the service's to the person (`PaneService.ask`). */
interface AskOf {
	readonly who: string;
	readonly workspaceId: string;
	readonly pane: string;
	readonly what: string;
	readonly title: string;
	readonly question: string;
	readonly rows: readonly AskRow[];
	/** Rows that arrive while it stands, after `rows`. */
	readonly later?: Promise<readonly AskRow[]>;
	/** Its rows' sessions are previewed (`PaneQuestion.sessionPreview`). */
	readonly sessionPreview?: boolean;
	/** Not answered by `pane answer`: what it says instead (`PersonQuestion.cliRefusal`). */
	readonly cliRefusal?: string;
	/** How long it waits; `ASK_TIMEOUT_MS` when not said. */
	readonly timeoutMs?: number;
}

class Declined extends Error {
	override readonly name = "Declined";
}

/** One question to the person, in the window. */
export interface PaneQuestion {
	readonly title: string;
	readonly question: string;
	readonly rows: readonly PaneQuestionRow[];
	/**
	 * The question previews its rows' earlier sessions beside the list
	 * (`QuickPickRequestWire.sessionPreview`): said when it is put up, before
	 * the rows that carry one arrive (`more`).
	 */
	readonly sessionPreview?: boolean;
}

/** A row of it: DevHub's words, and the same in English (`QuickPickRowWire.english`). */
export interface PaneQuestionRow {
	readonly label: string;
	readonly english: string;
	/** The second line: what else the row says. */
	readonly detail?: string;
	/** Why the row cannot be chosen: it is listed with the reason. */
	readonly unavailable?: string;
	/**
	 * The earlier session the row goes on with, previewed beside the list
	 * in a question that declares `sessionPreview`.
	 */
	readonly session?: SessionRowWire;
}

export interface PaneServicePorts {
	/** Where the panes are, and the calls that pane them. */
	readonly layout: PaneLayout;
	/** The PTY server of the Workspace's machine: what runs in its panes. */
	ptys(workspaceId: string): Promise<PtyServer>;
	readonly owners: PaneOwners;
	/** Every open Workspace, for `--workspace` and the default. */
	workspaces(): readonly NamedWorkspace[];
	/** The Workspace on screen, for the person's lines. */
	viewedWorkspace(): string | undefined;
	/** What the Sidebar calls this Agent; undefined when DevHub has none. */
	agentName(agentId: string): string | undefined;
	/** Something that should not happen, said where the person looks. */
	anomaly(message: string): void;
	/**
	 * What anyone but the person may do with a Workspace's terminals
	 * (`model/terminalModes.ts`): the one fact the gate (`mayAct`) reads.
	 */
	terminalAccess(workspaceId: string): TerminalAccess;
	/**
	 * Agent `agentId` acts on a pane's page: named it, or opened it
	 * (`AppModel.touchPage`, which the pane's look is drawn from).
	 */
	touched(workspaceId: string, pane: Pane, agentId: string): void;
	/**
	 * Show one of a Workspace's pages: its tree, its browser's tab in front
	 * or its Editor at their panes (`AppController.showWorkspacePage`).
	 */
	showPage(
		workspaceId: string,
		page: "terminal" | "browser" | "editor",
		focus: boolean,
	): Promise<void>;
	/**
	 * Put a question up in the window: the row chosen (0 first), -1 when it
	 * was closed without one. `close` takes it down unanswered.
	 */
	ask(question: PaneQuestion): {
		readonly answer: Promise<number>;
		close(): void;
		/**
		 * Rows that were not at hand when it was put up, after the ones it
		 * has (the rows shown keep their numbers).
		 */
		more(rows: readonly PaneQuestionRow[]): void;
	};
	readonly clock?: PaneClock;
}

export interface PaneClock {
	now(): number;
	sleep(ms: number): Promise<void>;
}

const REAL_CLOCK: PaneClock = {
	now: () => Date.now(),
	sleep: (ms) =>
		new Promise((resolve) => {
			setTimeout(resolve, ms);
		}),
};

/** How long a question waits for the person before it is no. */
export const ASK_TIMEOUT_MS = 90_000;
const POLL_MS = 250;

/** One row of a question: the word that answers it from the CLI, and its label. */
interface AskRow extends PaneQuestionRow {
	readonly word: string;
}

/**
 * What an act in a pane is, for who may do it (`mayAct`): `"run"` runs
 * something in a terminal; `"text"` writes to it what only edits or moves
 * (text, a key that runs nothing); `"arrange"` is anything else an Agent
 * may do in a pane of its own.
 */
type PaneAct = "arrange" | "text" | "run";

/** The question before an act the asker may not do on its own (`mayAct`). */
const PERMISSION_ROWS: readonly (AskRow & { readonly word: AskAnswer })[] = [
	{ word: "once", label: "許可 (今回だけ)", english: "Allow (This Once)" },
	{
		word: "pane",
		label: "許可 (このペーンはこの相手に任せる)",
		english: "Allow (Leave This Pane to This Asker)",
	},
	{ word: "deny", label: "拒否", english: "Deny" },
];

/** Each kind, as the person reads it in the window. */
const KIND_LABELS: Readonly<Record<PageKind, string>> = {
	terminal: "ターミナル",
	agent: "エージェント",
	editor: "エディタ",
	browser: "ブラウザ",
	page: "ページ",
	group: "グループ",
	board: "ボード",
};

/** The same, as a row's English name says it. */
const KIND_ENGLISH: Readonly<Record<PageKind, string>> = {
	terminal: "Terminal",
	agent: "Agent",
	editor: "Editor",
	browser: "Browser",
	page: "Page",
	group: "Group",
	board: "Board",
};

/** The question before closing what would lose something (the person's own close). */
const CLOSE_ROWS: readonly AskRow[] = [
	{ word: "close", label: "閉じる", english: "Close" },
	{ word: "cancel", label: "閉じない", english: "Don't Close" },
];

/**
 * A question another part of DevHub puts to the person through the
 * service (`PaneService.question`): asked as the service's own are.
 */
export interface PersonQuestion {
	/** Who asks, as the heading and `pane asks` say it. */
	readonly who: string;
	readonly workspaceId: string;
	/** What it is about, where `pane asks` names a pane. */
	readonly about: string;
	/** What would be done, for `pane asks`. */
	readonly what: string;
	readonly title: string;
	readonly question: string;
	/** Its rows, each with the word that answers it from the CLI. */
	readonly rows: readonly (PaneQuestionRow & { readonly word: string })[];
	/**
	 * Set for a question `pane answer` must not answer — the approval of a
	 * secret's fill, which any shell of the person's user could otherwise
	 * give for itself (`secrets/credentials.ts`): what `pane answer` says
	 * instead, and `pane asks` shows in place of its words.
	 */
	readonly cliRefusal?: string;
	/** How long it waits for the person; `ASK_TIMEOUT_MS` when not said. */
	readonly timeoutMs?: number;
}

/** A question waiting for the person (`pane asks`). */
export interface PendingAsk {
	readonly id: string;
	readonly who: string;
	readonly workspaceId: string;
	/** The pane it is about. */
	readonly pane: string;
	readonly what: string;
	/** The words that answer it (`pane answer <id> <word>`). */
	readonly words: readonly string[];
	/** ms since the epoch. */
	readonly since: number;
	/** Not answered by `pane answer`: how it is answered instead. */
	readonly cliRefusal?: string;
}

interface Waiting extends PendingAsk {
	/** One of `words`; undefined: not answered (refused, gone, timed out). */
	settle(answer: string | undefined): void;
}

/** What one actor is called in an owner record. */
export function actorKey(actor: PaneActor): string | undefined {
	switch (actor.kind) {
		case "person":
			return undefined;
		case "agent":
			return `agent:${actor.agentId}`;
		case "external":
			return `external:${actor.label}`;
	}
}

/** Text that is only text: no control character. */
function plainText(text: string): boolean {
	// eslint-disable-next-line no-control-regex
	return !/[\u0000-\u001f\u007f]/u.test(text);
}

/** The panes a close of `scope` takes, from `pane` (`CloseScope`). */
function closeSet(
	panes: readonly Pane[],
	pane: Pane,
	scope: CloseScope,
): readonly Pane[] {
	switch (scope) {
		case "pane":
			return [pane];
		case "tab":
			return panes.filter((one) => one.tab === pane.tab);
		case "kind":
			return panes.filter((one) => one.of === pane.of);
	}
}

/** The pane `pane swap` takes when it is given none: the next in its split. */
function layoutPartner(
	layout: WorkspaceLayout | undefined,
	pane: string,
): string | undefined {
	return layout === undefined ? undefined : swapPartner(layout, pane);
}

/** Keys that only edit or move, never run or stop anything. */
const HARMLESS_NAMES: ReadonlySet<string> = new Set([
	"Up",
	"Down",
	"Left",
	"Right",
	"Home",
	"End",
	"PageUp",
	"PageDown",
	"BS",
	"Del",
	"Tab",
	"Esc",
	"Insert",
]);

function harmless(key: KeyStroke): boolean {
	if (key.ctrl || key.alt) return false;
	if ("char" in key.key) return plainText(key.key.char);
	return HARMLESS_NAMES.has(key.key.name);
}

/** Vim's notation, read into keys; throws, saying which, on one that is none. */
export function keyStrokes(words: readonly string[]): readonly KeyStroke[] {
	return words.flatMap((word) =>
		parseKeys(word).map((spelled): KeyStroke => {
			const parts = keyParts(spelled);
			if (parts.modifiers.has("D"))
				throw new Error(
					`${spelled}: ターミナルに Cmd キーはありません (C- は Control、M- は Alt)`,
				);
			if (parts.name === "Char" || parts.name === "Commit")
				throw new Error(`${spelled} は押せるキーではありません`);
			return {
				spelled,
				ctrl: parts.modifiers.has("C"),
				alt: parts.modifiers.has("M"),
				shift: parts.modifiers.has("S"),
				key:
					parts.name !== undefined
						? { name: parts.name }
						: { char: parts.char ?? spelled },
			};
		}),
	);
}

/**
 * The requests that read or write what a pane's page is — its program,
 * its screen — and so read the pages first (`PaneService.panesOf`). Every
 * other arranges the tree and reads the tree (`shown`); `list`, `wait` and
 * `run` read as they go.
 */
const READS_PAGES: ReadonlySet<PaneRequest["kind"]> = new Set([
	"type",
	"keys",
	"paste",
	"capture",
	"signal",
]);

export class PaneService {
	private readonly clock: PaneClock;
	private readonly waiting = new Map<string, Waiting>();
	/** The question on screen; the rest wait their turn behind it. */
	private asking: Promise<void> = Promise.resolve();
	private nextAsk = 1;
	/** Agent ids already said to be unknown (`checkCaller`). */
	private readonly unknown = new Set<string>();

	constructor(private readonly ports: PaneServicePorts) {
		this.clock = ports.clock ?? REAL_CLOCK;
	}

	/** One line's words (`devhub --tell pane …`, a binding's args). */
	async runWords(
		name: PaneCommandName,
		words: readonly string[],
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const read = readArgs(paneDeclaration(name), words);
		if (read.kind === "help") {
			const text = helpText(read.command);
			return { message: text, data: { help: text }, output: true };
		}
		if (read.kind !== "run") throw new Error(read.message);
		return this.run(read.invocation, caller);
	}

	/** One invocation, read already (the `:` line's). */
	async run(invocation: Invocation, caller: PaneCaller): Promise<PaneAnswer> {
		this.checkCaller(caller);
		const request = paneRequest(invocation);
		if ("error" in request) throw new Error(request.error);
		// The questions are the window's, not a Workspace's.
		if (request.kind === "asks") return asksAnswer(this.pendingAsks());
		if (request.kind === "answer") return this.answer(request, caller);
		const workspace = this.workspaceFor(workspaceOf(invocation), caller);
		try {
			return await this.perform(
				withFolder(withStdin(request, caller.stdin), caller, workspace),
				workspace,
				caller,
			);
		} catch (failure: unknown) {
			if (!(failure instanceof Declined)) throw failure;
			return {
				message: failure.message,
				data: { declined: true },
				output: false,
				declined: true,
			};
		}
	}

	/** The questions waiting for the person. */
	pendingAsks(): readonly PendingAsk[] {
		return [...this.waiting.values()].map(({ settle: _settle, ...ask }) => ask);
	}

	// --- the Workspace and its panes ------------------------------------

	private workspaceFor(
		named: string | undefined,
		caller: PaneCaller,
	): NamedWorkspace {
		const all = this.ports.workspaces();
		if (named !== undefined) return findWorkspace(all, named, caller.machine);
		if (caller.workspaceId !== undefined)
			return findWorkspace(all, caller.workspaceId, undefined);
		if (caller.actor.kind === "agent")
			return findWorkspace(all, "scratch", undefined);
		if (caller.actor.kind === "external")
			throw new Error(
				"--workspace <w> を付けてください。この devhub は DevHub の中で動いていないので、既定のワークスペースがありません。",
			);
		const viewed = this.ports.viewedWorkspace();
		if (viewed === undefined)
			throw new Error(
				"画面にワークスペースがありません。--workspace <w> を付けてください。",
			);
		return findWorkspace(all, viewed, undefined);
	}

	/**
	 * The Workspace's panes, read now; none is an empty list (nothing laid
	 * out). What `pane list` answers with, and what the commands that act
	 * on a pane refuse on when it is empty (`panesOf`).
	 */
	private async allPanes(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = (await this.ports.layout.list(workspace.id)) ?? [];
		this.ports.owners.keepOnly(
			workspace.id,
			panes.map((pane) => pane.id),
		);
		return panes;
	}

	/** The Workspace's panes, for a command that acts on one: refused when there is none. */
	private async panesOf(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = await this.allPanes(workspace);
		if (panes.length === 0)
			throw new Error(
				`${workspace.name} には何も並んでいません。pane tab new でターミナルを始めてください。`,
			);
		return panes;
	}

	/**
	 * The Workspace's panes as the tree has them (`PaneLayout.known`): no
	 * round trip, so what their pages are may be as old as the last
	 * reading. Before the first reading, that reading.
	 */
	private async shown(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = this.ports.layout.known(workspace.id);
		if (panes === undefined || panes.length === 0)
			return this.panesOf(workspace);
		this.ports.owners.keepOnly(
			workspace.id,
			panes.map((pane) => pane.id),
		);
		return panes;
	}

	/** The pane `selector` names; an Agent naming it touches its page. */
	private find(
		selector: PaneSelector,
		panes: readonly Pane[],
		caller: PaneCaller,
		workspace: NamedWorkspace,
	): Pane {
		const pane = this.named(selector, panes, caller, workspace.machine);
		this.touch(workspace, pane, caller);
		return pane;
	}

	/** An Agent acting on a pane touches its page; anyone else, nothing. */
	private touch(
		workspace: NamedWorkspace,
		pane: Pane,
		caller: PaneCaller,
	): void {
		if (caller.actor.kind === "agent")
			this.ports.touched(workspace.id, pane, caller.actor.agentId);
	}

	private named(
		selector: PaneSelector,
		panes: readonly Pane[],
		caller: PaneCaller,
		/** The Workspace's machine: a terminal named on another is not its. */
		machine: string,
	): Pane {
		switch (selector.kind) {
			case "id": {
				const pane = panes.find((one) => one.id === selector.id);
				if (pane === undefined)
					throw new Error(
						`このワークスペースにペーン ${selector.id} はありません (pane list で一覧できます)。`,
					);
				return pane;
			}
			case "focused": {
				const pane = panes.find((one) => one.tabActive && one.active);
				if (pane === undefined)
					throw new Error("キーボードを持つペーンがありません。");
				return pane;
			}
			case "page": {
				const shows = panes.filter(
					(one) => one.of === selector.of && one.page === selector.page,
				);
				const pane =
					shows.find((one) => one.rendering.kind === "live") ?? shows[0];
				if (pane === undefined)
					throw new Error(
						`${selector.of} ${selector.page} を表示しているペーンはありません (pane list で一覧できます)。`,
					);
				return pane;
			}
			case "relative": {
				const tab = panes.filter((one) => one.tabActive);
				const at = tab.findIndex((one) => one.active);
				if (at < 0) throw new Error("キーボードを持つペーンがありません。");
				const count = tab.length;
				switch (selector.which) {
					case "next":
						return tab[(at + 1) % count]!;
					case "prev":
						return tab[(at + count - 1) % count]!;
					case "first":
						return tab[0]!;
					case "last":
						return tab[count - 1]!;
					case "back": {
						const pane = tab.find((one) => one.previous === true);
						if (pane === undefined)
							throw new Error(
								"back: このタブでほかにキーボードを持ったペーンがありません。",
							);
						return pane;
					}
				}
				throw new Error(`${String(selector.which)} のペーンはありません。`);
			}
			case "self": {
				const pane =
					caller.selfTty === undefined ||
					caller.selfTty === "" ||
					(caller.machine !== undefined && caller.machine !== machine)
						? undefined
						: panes.find((one) => one.program?.tty === caller.selfTty);
				if (pane === undefined)
					throw new Error(
						caller.actor.kind === "agent"
							? "self: エージェント自身のペーンはこのワークスペースのペーンではありません。ペーンの id を渡すか、term run / pane split で自分のものを作ってください。"
							: "self: この devhub はこのワークスペースのペーンで動いていません。",
					);
				return pane;
			}
			case "position": {
				const tabPanes = panes.filter((one) =>
					selector.tab === undefined ? one.tabActive : one.tab === selector.tab,
				);
				if (tabPanes.length === 0)
					throw new Error(`タブ ${String(selector.tab)} はありません。`);
				const matches = tabPanes.filter(
					(one) => paneWhere(one, tabPanes) === selector.where,
				);
				if (matches.length === 1) return matches[0]!;
				const listed = tabPanes
					.map((one) => `${one.id} ${paneWhere(one, tabPanes)}`)
					.join(", ");
				throw new Error(
					matches.length === 0
						? `そこの ${selector.where} にペーンはありません: ${listed}。`
						: `${selector.where} は ${String(matches.length)} 個のペーンに当たります。id で指定してください: ${listed}。`,
				);
			}
		}
	}

	// --- who may ---------------------------------------------------------

	/** An owner record as the person reads it: an Agent by its Sidebar name. */
	private ownerText(owner: string | undefined): string {
		if (owner === undefined) return "マスター";
		const [kind, ...rest] = owner.split(":");
		const name = rest.join(":");
		if (kind !== "agent") return `${name} (DevHub の外)`;
		const known = this.ports.agentName(name);
		return known === undefined
			? `DevHub の知らないエージェント (${name})`
			: `エージェント ${known}`;
	}

	/**
	 * An owner record in the window's words: the person reads Japanese
	 * there, and the CLI's English (`ownerText`) only from the CLI.
	 */
	private ownerWords(owner: string | undefined): string {
		if (owner === undefined) return "あなた";
		const [kind, ...rest] = owner.split(":");
		const name = rest.join(":");
		if (kind !== "agent") return `${name} (DevHub の外)`;
		const known = this.ports.agentName(name);
		return known === undefined
			? `DevHub が知らないエージェント (${name})`
			: `エージェント ${known}`;
	}

	/**
	 * An Agent's request names an Agent DevHub does not have (a stale or
	 * made-up DEVHUB_ORIGIN): it stays guarded as an Agent, and is said once.
	 */
	private checkCaller(caller: PaneCaller): void {
		if (caller.actor.kind !== "agent") return;
		const id = caller.actor.agentId;
		if (this.ports.agentName(id) !== undefined || this.unknown.has(id)) return;
		this.unknown.add(id);
		this.ports.anomaly(
			`devhub --tell pane/term が、DevHub にないエージェント ${id} から来ました (DEVHUB_ORIGIN の名前)。エージェントとして扱うので、マスターのペーンで動く前に聞きます。`,
		);
	}

	/**
	 * Whether the caller may do `act` in `pane` without asking. The person
	 * may do anything. Anyone else may arrange, stop or close what is its
	 * own or was let to it. What it may write to a terminal is the
	 * Workspace's terminal access (`model/terminalModes.ts`), the one fact:
	 * Off, nothing; Text only, text, but running something (`"run"`:
	 * Return, a control key, a command) is never the caller's on its own
	 * say, its own pane included (statiolake/project-items#272) — only the
	 * person's word lets it, this once or for the pane (`pane share`, or
	 * "this pane" to the question); Full access, both.
	 */
	private mayAct(
		caller: PaneCaller,
		workspaceId: string,
		pane: Pane,
		act: PaneAct = "arrange",
	): boolean {
		const key = actorKey(caller.actor);
		if (key === undefined) return true;
		if (act === "arrange") return this.ports.owners.allows(pane.id, key);
		const access = this.ports.terminalAccess(workspaceId);
		if (access === "off") return false;
		if (act === "text" || access === "full") return true;
		return this.ports.owners.granted(pane.id, key);
	}

	/**
	 * A write to a terminal while the Workspace's terminal access is Off:
	 * refused at once, nobody asked — no grant and no answer lets it.
	 */
	private refuseWhileOff(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		act: PaneAct,
	): void {
		if (act === "arrange" || actorKey(caller.actor) === undefined) return;
		if (this.ports.terminalAccess(workspace.id) === "off")
			throw new Error(terminalOffRefusal(workspace.name));
	}

	/** Go on when the caller may; else ask the person; throws on no. */
	private async permit(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: Pane,
		what: string,
		act: PaneAct = "arrange",
	): Promise<void> {
		this.refuseWhileOff(caller, workspace, act);
		if (this.mayAct(caller, workspace.id, pane, act)) return;
		const key = actorKey(caller.actor)!;
		const answer = await this.consent(caller, workspace, {
			pane: pane.id,
			what,
			// The pane by what its tab calls it, the id only on the CLI's line.
			where: `${paneName(pane)} (${pane.program?.command ?? KIND_LABELS[pane.of]}、${this.ownerWords(this.ports.owners.owner(pane.id))}のもの)`,
		});
		// Switched off while the question waited: the answer is too late.
		this.refuseWhileOff(caller, workspace, act);
		if (answer === "pane") this.ports.owners.grant(workspace.id, pane.id, key);
	}

	/**
	 * A new terminal given a command runs it at once, so it is asked for
	 * as Return is (`mayAct`'s "run"): the person's word before anything
	 * is made, or none needed when the person asked for it themselves or
	 * it starts only a shell. "This pane" lets the caller have the pane
	 * once made (`grantOpened`). Throws on no.
	 */
	private async consentToRun(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		what: PaneWhat,
		where: string,
	): Promise<boolean> {
		if (!consented(caller, what) || what.kind !== "new") return false;
		this.refuseWhileOff(caller, workspace, "run");
		if (this.ports.terminalAccess(workspace.id) === "full") return false;
		const { command, cwd } = what.terminal!;
		const answer = await this.consent(caller, workspace, {
			pane: "",
			what: `コマンドを実行する: ${command.join(" ")}`,
			where: `${where} (${cwd ?? "既定のフォルダ"})`,
		});
		this.refuseWhileOff(caller, workspace, "run");
		return answer === "pane";
	}

	/** A new pane the person let the caller have (`consentToRun`'s "this pane"). */
	private grantOpened(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		opened: PaneAnswer,
	): void {
		const key = actorKey(caller.actor);
		if (key === undefined) return;
		const id = (opened.data as { pane: string }).pane;
		this.ports.owners.grant(workspace.id, id, key);
	}

	/**
	 * The one question before an act the caller may not do on its own
	 * (`PERMISSION_ROWS`): "once" or "pane"; anything else throws.
	 */
	private async consent(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		ask: {
			readonly pane: string;
			readonly what: string;
			readonly where: string;
		},
	): Promise<"once" | "pane"> {
		const key = actorKey(caller.actor)!;
		const who = this.ownerWords(key);
		const answer = await this.asked(caller, {
			who: this.ownerText(key),
			workspaceId: workspace.id,
			pane: ask.pane,
			what: ask.what,
			title: `${who} の操作の確認`,
			// The heading is one line, so what is asked leads; where, on the
			// line under it.
			question: `${who}: ${ask.what}\n${workspace.name} の${ask.where}`,
			rows: PERMISSION_ROWS,
		});
		if (answer === "once" || answer === "pane") return answer;
		throw new Error(
			`マスターは許しませんでした (${ask.what}${ask.pane === "" ? "" : ` (${ask.pane})`})。繰り返し聞かず、会話の中でマスターに聞いてください。`,
		);
	}

	/**
	 * What goes in a new pane the person is asked to choose (`--choose`):
	 * the one picker, a row for each thing that can be made (`variants`: a
	 * terminal, an Agent of each profile, an Editor window, a browser tab),
	 * each made at once when chosen, then the Workspace's things a pane may
	 * show again (`showable`). A row's word answers it from the CLI
	 * (`new:terminal`, `new:agent:<profile>`, `browser:<id>`). Throws when it
	 * was not answered.
	 */
	private async choose(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: string,
		where: string,
	): Promise<PaneWhat> {
		const what = `${where}に開くものを選ぶ`;
		const made = [...this.ports.layout.variants(workspace.id)];
		const shown = await this.ports.layout.showable(workspace.id);
		const row = (one: Variant): AskRow => ({
			word: variantWord(one),
			label: one.label ?? `新しい${KIND_LABELS[one.of]}`,
			english: one.english ?? `New ${KIND_ENGLISH[one.of]}`,
			...(one.detail === undefined ? {} : { detail: one.detail }),
			...(one.session === undefined ? {} : { session: one.session }),
			...(one.unavailable === undefined
				? {}
				: { unavailable: one.unavailable }),
		});
		const rows: AskRow[] = [
			...made.map(row),
			...shown.map((one) => ({
				word: `${one.of}:${one.page}`,
				label: `${KIND_LABELS[one.of]}: ${one.label}`,
				english: `${KIND_ENGLISH[one.of]}: ${one.label}`,
			})),
		];
		// What can be gone on with (an Agent's earlier sessions) is read from
		// the CLIs' own stores, which takes as long as they are large: the
		// question is put up without waiting for it, and its rows arrive
		// under the ones at hand. A listing that cannot be read is a row
		// that says so, never a missing source.
		const later = this.ports.layout.resumable(workspace.id).then(
			(before): AskRow[] => {
				made.push(...before);
				return before.map(row);
			},
			(error: unknown): AskRow[] => [
				{
					word: "resume:unread",
					label: "以前のセッション",
					english: "Earlier Sessions",
					unavailable: `読み取れませんでした: ${error instanceof Error ? error.message : String(error)}`,
				},
			],
		);
		const answer = await this.ask(caller, {
			who: this.asker(caller),
			workspaceId: workspace.id,
			pane,
			what,
			title: `${workspace.name}: ${what}`,
			question: `${workspace.name} の${where}に開くもの`,
			rows,
			later,
			// Its earlier sessions come in `later`: the column is declared now.
			sessionPreview: true,
		});
		const variant = made.find(
			(one) => one.unavailable === undefined && variantWord(one) === answer,
		);
		if (variant !== undefined) return variant.what;
		const one = shown.find((each) => `${each.of}:${each.page}` === answer);
		if (one !== undefined)
			return { kind: "existing", of: one.of, page: one.page };
		throw new Error(`新しいペーンに置くものが選ばれませんでした (${where})。`);
	}

	/**
	 * What a new pane shows (`split`, `tab new`): a terminal, by the one
	 * rule — the shell, or the command given, in `--cwd`, else the asking
	 * command's folder, else the folder of the pane it is made from (the
	 * focused one's for a tab), else the Workspace's; a new one of the kind
	 * `--kind` names; or, with `--choose`, what the person picks.
	 */
	private async newWhat(
		page: NewPage,
		caller: PaneCaller,
		workspace: NamedWorkspace,
		from: Pane | undefined,
		where: string,
		tab: boolean,
	): Promise<PaneWhat> {
		if (page.kind === "choose")
			return this.choose(caller, workspace, from?.id ?? "", where);
		if (page.kind === "same") {
			// Nothing laid out to be like: the first terminal, as `tab new`.
			if (from === undefined)
				return {
					kind: "new",
					of: "terminal",
					terminal: { command: [], keep: false },
				};
			return this.ports.layout.same(workspace.id, from, tab);
		}
		if (page.kind !== "terminal") {
			if (!this.ports.layout.makeable().includes(page.kind))
				throw new Error(
					`--kind ${page.kind}: ${page.kind} は頼んで作るものではありません。--choose ならワークスペースのものから選べます。`,
				);
			return {
				kind: "new",
				of: page.kind,
				...("start" in page && page.start !== undefined
					? { agent: page.start }
					: {}),
				...(page.kind === "editor"
					? {
							editor: {
								...(page.buffer === undefined ? {} : { buffer: page.buffer }),
								// Split from an Editor window: the new one takes its cursors.
								...(from?.of === "editor" ? { from: from.page } : {}),
							},
						}
					: {}),
			};
		}
		// The one rule (`PaneContext`): in the context of the pane it is
		// opened from, its folder unless `--cwd` names one.
		return {
			kind: "new",
			of: "terminal",
			terminal: this.terminalIn(
				page,
				from === undefined ? {} : this.ports.layout.context(workspace.id, from),
			),
		};
	}

	/** The terminal `page` asks for, started in `context` (`PaneContext`). */
	private terminalIn(
		page: Extract<NewPage, { readonly kind: "terminal" }>,
		context: PaneContext,
	): NewTerminal {
		const cwd = page.cwd ?? context.cwd;
		return {
			command: page.command,
			keep: page.keep,
			...(cwd === undefined || cwd === "" ? {} : { cwd }),
			// `--cwd` names a folder of the machine's: the machine's shell.
			...(context.container === true && page.cwd === undefined
				? { container: true as const }
				: {}),
		};
	}

	/**
	 * `what`, said again once the panes are read (`FreshWhat`): it was
	 * worked out from the tree as known so the pane could be laid out at
	 * once, and where the new page starts is the folder its pane of origin
	 * is in now. What the person chose, and a kind that is not made in a
	 * pane's context, are what they were.
	 */
	private newAgain(
		what: PaneWhat,
		page: NewPage,
		workspace: NamedWorkspace,
		read: readonly Pane[],
		from: string | undefined,
		tab: boolean,
	): PaneWhat {
		const pane = read.find((one) => one.id === from);
		if (pane === undefined || what.kind !== "new") return what;
		if (page.kind === "same")
			return this.ports.layout.same(workspace.id, pane, tab);
		if (page.kind !== "terminal" || what.terminal === undefined) return what;
		return {
			...what,
			terminal: this.terminalIn(
				page,
				this.ports.layout.context(workspace.id, pane),
			),
		};
	}

	/**
	 * Close panes, all or none (`PaneLayout.close`): a kind that refuses
	 * to end what it shows says what would be lost. Asked for on another's
	 * behalf (the CLI, an Agent, an extension) that is the error, and
	 * nothing closes unless forced; asked for by the person's own hand in
	 * the window it is their intent, so it is the question (close anyway /
	 * cancel), never a failure.
	 */
	private async closePanes(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		panes: readonly Pane[],
		force: boolean,
		top = false,
		alone = false,
	): Promise<void> {
		const ids = panes.map((pane) => pane.id);
		try {
			await this.ports.layout.close(workspace.id, ids, force, top, alone);
		} catch (failure: unknown) {
			if (!(failure instanceof EndRefused) || caller.own !== true)
				throw failure;
			const answer = await this.ask(caller, {
				who: "you",
				workspaceId: workspace.id,
				pane: ids.join(" "),
				what: "閉じると失われるものがあるペーンを閉じる",
				title: `${workspace.name}: ペーンを閉じる`,
				question: `閉じると、次のものが失われます\n${endLosses(failure.refusals)}`,
				rows: CLOSE_ROWS,
			});
			// Kept, or left unanswered: the panes stay, as the person left them.
			if (answer !== "close")
				throw new Declined(
					"何も閉じていません。マスターはペーンを残しました。",
				);
			await this.ports.layout.close(workspace.id, ids, true, top, alone);
		}
		for (const id of ids) this.ports.owners.forget(id);
	}

	/**
	 * Put another part of DevHub's question to the person, as the service's
	 * own are: in the window, and through `pane asks` / `pane answer` (the
	 * person's only), no answer within `ASK_TIMEOUT_MS` being none. The
	 * word of the row chosen; undefined when none was (dismissed, timed
	 * out, `gone`).
	 */
	question(
		ask: PersonQuestion,
		gone?: AbortSignal,
	): Promise<string | undefined> {
		return this.asked(
			{
				actor: { kind: "person" },
				...(gone === undefined ? {} : { gone }),
			},
			{
				who: ask.who,
				workspaceId: ask.workspaceId,
				pane: ask.about,
				what: ask.what,
				title: ask.title,
				question: ask.question,
				rows: ask.rows,
				...(ask.cliRefusal === undefined ? {} : { cliRefusal: ask.cliRefusal }),
				...(ask.timeoutMs === undefined ? {} : { timeoutMs: ask.timeoutMs }),
			},
		);
	}

	/** Who asks a question, as its heading says: the person, or the Agent by name. */
	private asker(caller: PaneCaller): string {
		return caller.actor.kind === "person"
			? "you"
			: this.ownerText(actorKey(caller.actor)!);
	}

	/**
	 * A question whose dismissal is an answer like its other rows (an
	 * Agent's request the person did not allow): the word, or undefined.
	 */
	private async asked(
		caller: PaneCaller,
		ask: AskOf,
	): Promise<string | undefined> {
		try {
			return await this.ask(caller, ask);
		} catch (failure: unknown) {
			if (failure instanceof Declined) return undefined;
			throw failure;
		}
	}

	/**
	 * Put one question to the person and wait for one of its rows' words.
	 * Dismissed by the person (Escape, a click outside), it throws
	 * `Declined`; undefined is a question nobody answered (no window, the
	 * caller gone, timed out).
	 */
	private async ask(
		caller: PaneCaller,
		ask: AskOf,
	): Promise<string | undefined> {
		const id = `q${String(this.nextAsk++)}`;
		let settle!: (answer: string | undefined) => void;
		const settled = new Promise<string | undefined>((resolve) => {
			settle = resolve;
		});
		let done = false;
		let declined = false;
		const words = ask.rows.map((row) => row.word);
		const waiting: Waiting = {
			id,
			who: ask.who,
			workspaceId: ask.workspaceId,
			pane: ask.pane,
			what: ask.what,
			words,
			since: this.clock.now(),
			...(ask.cliRefusal === undefined ? {} : { cliRefusal: ask.cliRefusal }),
			settle: (answer) => {
				if (done) return;
				done = true;
				this.waiting.delete(id);
				settle(answer);
			},
		};
		this.waiting.set(id, waiting);
		const onGone = () => {
			waiting.settle(undefined);
		};
		caller.gone?.addEventListener("abort", onGone);
		const timer = this.clock.sleep(ask.timeoutMs ?? ASK_TIMEOUT_MS).then(() => {
			waiting.settle(undefined);
		});
		void timer;
		// One question in the window at a time: a second would replace the first.
		const shown = this.asking.then(async () => {
			if (done) return;
			let modal: ReturnType<PaneServicePorts["ask"]>;
			try {
				modal = this.ports.ask({
					// The person's screen: what is asked, and nothing for another
					// reader. The CLI finds the question, its id and the words it
					// takes through `pane asks`.
					title: ask.title,
					question: ask.question,
					rows: ask.rows.map(({ word: _word, ...row }) => row),
					...(ask.sessionPreview === true ? { sessionPreview: true } : {}),
				});
			} catch {
				// No window to ask in: nobody can answer.
				waiting.settle(undefined);
				return;
			}
			void settled.then(() => {
				modal.close();
			});
			void ask.later?.then((rows) => {
				if (done || rows.length === 0) return;
				words.push(...rows.map((one) => one.word));
				modal.more(rows.map(({ word: _word, ...one }) => one));
			});
			const row = await Promise.race([modal.answer, settled.then(() => -1)]);
			// The sheet closed with no row, and not by this: the person's no.
			if (!done && words[row] === undefined) declined = true;
			waiting.settle(words[row]);
		});
		this.asking = shown.catch(() => undefined);
		const answer = await settled;
		caller.gone?.removeEventListener("abort", onGone);
		if (declined)
			throw new Declined(
				`何もしていません。マスターは何も選びませんでした (${ask.what})。`,
			);
		return answer;
	}

	// --- doing it --------------------------------------------------------

	private async perform(
		request: Exclude<PaneRequest, { kind: "asks" | "answer" }>,
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.ports.layout;
		const ws = workspace.id;
		// A request that arranges panes reads the tree, which is DevHub's own
		// and at hand, so a key is answered in the next frame; one that reads
		// or writes what a pane's page is (its program, its screen) reads the
		// pages, a round trip to their backends (`READS_PAGES`).
		const panesOf = READS_PAGES.has(request.kind)
			? () => this.panesOf(workspace)
			: () => this.shown(workspace);
		const one = async (selector: PaneSelector) =>
			this.find(selector, await panesOf(), caller, workspace);
		switch (request.kind) {
			case "list":
				return this.list(workspace, caller);
			case "show":
				await this.ports.showPage(ws, request.page, request.focus);
				return {
					message: `${workspace.name} の ${request.page} を表示しました。`,
					data: { workspaceId: ws, page: request.page, focus: request.focus },
					output: false,
				};
			case "split": {
				const panes = await panesOf();
				const of = this.find(request.of, panes, caller, workspace);
				// Before anything is asked: a refused press shows no picker.
				if (caller.own === true) allowed(port.current(ws), "add", [of.id]);
				const where = `${paneName(of)}の${directionWord(request.direction)}`;
				const what = await this.newWhat(
					request.page,
					caller,
					workspace,
					of,
					where,
					false,
				);
				// What the person picked (`--choose`) is theirs already.
				const asked = request.page.kind !== "choose" && consented(caller, what);
				const grant =
					asked && (await this.consentToRun(caller, workspace, what, where));
				const size: PaneSize | undefined =
					request.size === undefined
						? undefined
						: request.size.kind === "percent"
							? { percent: request.size.percent }
							: { cells: (request.size as { cells: number }).cells };
				const id = await port.split(ws, of.id, request.direction, {
					...(size === undefined ? {} : { size }),
					focus: request.focus,
					...(request.bound === true ? { bound: true } : {}),
					what,
					fresh: (read) =>
						asked
							? what
							: this.newAgain(
									what,
									request.page,
									workspace,
									read,
									of.id,
									false,
								),
				});
				const opened = await this.opened(workspace, id, caller, "split");
				if (grant) this.grantOpened(caller, workspace, opened);
				return opened;
			}
			case "tab-new": {
				// With nothing laid out (nothing yet, or its panes lost) it is the first.
				const panes =
					this.ports.layout.known(ws) ??
					(await this.ports.layout.list(ws)) ??
					[];
				const from = panes.find((one) => one.tabActive && one.active);
				const what = await this.newWhat(
					request.page,
					caller,
					workspace,
					from,
					"新しいタブ",
					true,
				);
				// What the person picked (`--choose`) is theirs already.
				const asked = request.page.kind !== "choose" && consented(caller, what);
				const grant =
					asked &&
					(await this.consentToRun(caller, workspace, what, "新しいタブ"));
				const id = await port.newTab(ws, {
					focus: request.focus,
					what,
					fresh: (read) =>
						asked
							? what
							: this.newAgain(
									what,
									request.page,
									workspace,
									read,
									from?.id,
									true,
								),
				});
				const opened = await this.opened(workspace, id, caller, "tab");
				if (grant) this.grantOpened(caller, workspace, opened);
				return opened;
			}
			case "tab-rename":
				await panesOf();
				await port.renameTab(ws, request.name);
				return done(
					request.name.trim() === ""
						? "画面のタブの名前をペーンのものに戻しました。"
						: `画面のタブの名前を ${request.name.trim()} にしました。`,
				);
			case "tab-select":
				await panesOf();
				await port.selectTab(ws, request.tab);
				return done(`タブ ${String(request.tab)} を表示しました。`);
			case "tab-move":
				await panesOf();
				await port.moveTab(ws, request.to);
				return done(
					typeof request.to === "number"
						? `画面のタブを ${String(request.to)} 番目にしました。`
						: `画面のタブを 1 つ${request.to === "next" ? "先" : "後"}に動かしました。`,
				);
			case "tab-join": {
				const panes = await this.panesOf(workspace);
				const of = request.of === undefined ? undefined : await one(request.of);
				// Its panes all move: each is asked for as a move is.
				for (const pane of panes.filter((p) => p.tab === request.tab))
					await this.permit(
						caller,
						workspace,
						pane,
						`タブ ${String(request.tab)} を別のタブへまとめる`,
					);
				await port.joinTab(ws, request.tab, request.side, of?.id);
				return done(
					of === undefined
						? `タブ ${String(request.tab)} を画面のタブの ${request.side} の端に入れました。`
						: `タブ ${String(request.tab)} を ${of.id} の ${request.side} に入れました。`,
				);
			}
			case "focus-choose": {
				const panes = await panesOf();
				const what = "移動先のペーンを選ぶ";
				const answer = await this.ask(caller, {
					who: this.asker(caller),
					workspaceId: ws,
					pane: "",
					what,
					title: `${workspace.name}: ${what}`,
					question: `${workspace.name} のタブとペーン`,
					rows: panes.map((pane) => ({
						word: pane.id,
						label: `タブ ${String(pane.tab)}: ${paneName(pane)}`,
						english: `Tab ${String(pane.tab)}: ${paneName(pane)}`,
					})),
				});
				const pane = panes.find((each) => each.id === answer);
				if (pane === undefined) throw new Error("ペーンが選ばれませんでした。");
				await port.focus(ws, pane.id);
				return done(`${pane.id} にキーボードを渡しました。`, pane.id);
			}
			case "move-choose": {
				const pane = await one(request.pane);
				const panes = await panesOf();
				const tabs = [...new Set(panes.map((each) => each.tab))]
					.filter((tab) => tab !== pane.tab)
					.sort((a, b) => a - b);
				const what = `${paneName(pane)}の移動先のタブを選ぶ`;
				const answer = await this.ask(caller, {
					who: this.asker(caller),
					workspaceId: ws,
					pane: pane.id,
					what,
					title: `${workspace.name}: ${what}`,
					question: `${workspace.name} の${paneName(pane)}を移すタブ`,
					rows: [
						...tabs.map((tab) => ({
							word: `t${String(tab)}`,
							label: `タブ ${String(tab)}: ${panes
								.filter((each) => each.tab === tab)
								.map(paneName)
								.join(" ")}`,
							english: `Tab ${String(tab)}`,
						})),
						{ word: "new-tab", label: "新しいタブ", english: "New Tab" },
					],
				});
				const to =
					answer === "new-tab"
						? ("new-tab" as const)
						: tabs
								.filter((tab) => `t${String(tab)}` === answer)
								.map((tab) => ({ tab }))[0];
				if (to === undefined) throw new Error("タブが選ばれませんでした。");
				await this.permit(
					caller,
					workspace,
					pane,
					`ペーンを動かす (${moveText(to)})`,
				);
				await port.move(ws, pane.id, to);
				return done(`${pane.id} moved ${moveText(to)}.`, pane.id);
			}
			case "focus": {
				const pane = await one(request.pane);
				await port.focus(ws, pane.id);
				return done(`${pane.id} にキーボードを渡しました。`, pane.id);
			}
			case "go":
				await panesOf();
				await port.go(ws, request.direction);
				return done(`キーボードを ${request.direction} に移しました。`);
			case "move": {
				const pane = await one(request.pane);
				const to =
					typeof request.to === "object" && "beside" in request.to
						? {
								beside: (await one(request.to.beside)).id,
								side: request.to.side,
							}
						: request.to;
				await this.permit(
					caller,
					workspace,
					pane,
					`ペーンを動かす (${moveText(to)})`,
				);
				await port.move(ws, pane.id, to);
				return done(`${pane.id} moved ${moveText(to)}.`, pane.id);
			}
			case "swap": {
				const pane = await one(request.pane);
				const partner =
					request.with === undefined
						? layoutPartner(port.current(ws), pane.id)
						: (await one(request.with)).id;
				if (partner === undefined)
					throw new Error(
						`${pane.id} はタブに 1 つだけです。入れ替える相手を --with で指定してください。`,
					);
				const other = await one({ kind: "id", id: partner });
				await this.permit(caller, workspace, pane, "ペーンを入れ替える");
				await this.permit(caller, workspace, other, "ペーンを入れ替える");
				await port.swap(ws, pane.id, other.id);
				return done(`${pane.id} と ${other.id} を入れ替えました。`, pane.id);
			}
			case "rotate": {
				const pane = await one(request.pane);
				await this.permit(caller, workspace, pane, "ペーンを回す");
				await port.rotate(ws, pane.id, request.reverse);
				return done(`${pane.id} を含む分割を回しました。`, pane.id);
			}
			case "resize": {
				const pane = await one(request.pane);
				await this.permit(caller, workspace, pane, "ペーンの大きさを変える");
				await port.resize(ws, pane.id, {
					...(request.width === undefined
						? {}
						: { width: sized(request.width, pane.width) }),
					...(request.height === undefined
						? {}
						: { height: sized(request.height, pane.height) }),
				});
				return done(`${pane.id} resized.`, pane.id);
			}
			case "equalize": {
				const panes = await panesOf();
				for (const pane of panes.filter((p) => p.tabActive))
					if (!this.mayAct(caller, ws, pane)) {
						await this.permit(
							caller,
							workspace,
							pane,
							"タブのペーンを等分する",
						);
						break;
					}
				await port.equalize(ws);
				return done("画面のタブのペーンを等しくしました。");
			}
			case "fix": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					"ペーンのサイズを固定・解除する",
				);
				const fixed = await port.fix(ws, pane.id, request.to);
				return done(
					fixed
						? `${pane.id} のサイズを固定しました。ほかのペーンが変わっても、このペーン自身を変えるまでそのままです。`
						: `${pane.id} のサイズの固定を解除しました。`,
					pane.id,
				);
			}
			case "broadcast": {
				const panes = await panesOf();
				const inTab = panes.filter((p) =>
					request.tab === undefined ? p.tabActive : p.tab === request.tab,
				);
				// What the person types there would go to panes that are theirs.
				for (const pane of inTab)
					if (!this.mayAct(caller, ws, pane)) {
						await this.permit(
							caller,
							workspace,
							pane,
							"タブのターミナルへの同時入力を切り替える",
						);
						break;
					}
				const on = await port.broadcast(ws, request.tab, request.to);
				const which =
					request.tab === undefined
						? "画面のタブ"
						: `タブ ${String(request.tab)}`;
				return done(
					on
						? `${which} のブロードキャストをオンにしました。1 つのターミナルに打ったものがすべてに送られます。`
						: `${which} のブロードキャストをオフにしました。`,
				);
			}
			case "switch": {
				const pane = await one(request.pane);
				await this.permit(caller, workspace, pane, "ペーンに映すものを替える");
				await port.retarget(ws, pane.id, request.to);
				return done(`${pane.id} shows ${pane.of} ${request.to}.`, pane.id);
			}
			case "detach": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					"ペーンに重ねたものを隣に出す",
				);
				await port.detach(ws, pane.id);
				return done(`${pane.id} を自分のペーンにしました。`, pane.id);
			}
			case "zoom": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					"ペーンをタブいっぱいにする / 戻す",
				);
				await port.zoom(ws, pane.id);
				return done(
					pane.zoomed
						? `${pane.id} をペーンに戻しました。`
						: `${pane.id} でタブを埋めました。`,
					pane.id,
				);
			}
			case "close": {
				const pane = await one(request.pane);
				const all = await panesOf();
				const closing = closeSet(all, pane, request.scope);
				if (closing.length === 0)
					throw new Error(
						`${pane.id} のタブは 1 つだけで、ほかに閉じるものがありません。`,
					);
				for (const one of closing)
					await this.permit(
						caller,
						workspace,
						one,
						OWNED[one.of]
							? `ペーンを閉じる (${one.program?.command ?? KIND_LABELS[one.of]} が終わる)`
							: "ペーンを閉じる",
					);
				await this.closePanes(
					caller,
					workspace,
					closing,
					request.force,
					request.top,
					request.alone,
				);
				return closing.length === 1
					? done(`${closing[0]!.id} を閉じました。`, closing[0]!.id)
					: done(`${closing.map((one) => one.id).join(", ")} を閉じました。`);
			}
			case "share": {
				if (caller.actor.kind !== "person")
					throw new Error("ペーンを共有できるのはマスターだけです。");
				if (this.ports.agentName(request.with) === undefined)
					throw new Error(
						`エージェント ${request.with} はいません (devhub --tell agent list で一覧できます)。`,
					);
				const pane = await one(request.pane);
				this.ports.owners.grant(ws, pane.id, `agent:${request.with}`);
				return done(
					`${this.ownerText(`agent:${request.with}`)} が ${pane.id} でものを動かしたり止めたりできるようにしました。`,
					pane.id,
				);
			}
			case "type": {
				const pane = this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`制御文字を含む文字を打つ: ${visible(request.text)}`,
					plainText(request.text) ? "text" : "run",
				);
				await (
					await this.ports.ptys(ws)
				).input(pane.id, { kind: "text", text: request.text });
				return done(`${pane.id} に入力しました。`, pane.id);
			}
			case "keys": {
				const pane = this.live(await one(request.pane));
				const keys = keyStrokes(request.keys);
				if (keys.length === 0)
					throw new Error("keys にはキーを 1 つ以上付けてください。");
				const risky = keys.filter((key) => !harmless(key));
				await this.permit(
					caller,
					workspace,
					pane,
					`キーを押す: ${keys.map((key) => key.spelled).join(" ")}`,
					risky.length > 0 ? "run" : "text",
				);
				await (
					await this.ports.ptys(ws)
				).input(pane.id, { kind: "keys", keys });
				return done(
					`Pressed ${String(keys.length)} key(s) in ${pane.id}.`,
					pane.id,
				);
			}
			case "paste": {
				const pane = this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`改行や制御文字を含む文字を貼り付ける: ${visible(request.text)}`,
					plainText(request.text.replace(/\t/gu, "")) ? "text" : "run",
				);
				await (
					await this.ports.ptys(ws)
				).input(pane.id, { kind: "paste", text: request.text });
				return done(`${pane.id} に貼り付けました。`, pane.id);
			}
			case "capture": {
				const pane = await one(request.pane);
				programOf(pane);
				const text = await this.capture(
					ws,
					pane.id,
					request.range,
					request.ansi,
				);
				return { message: text, data: { pane: pane.id, text }, output: true };
			}
			case "wait":
				return this.wait(workspace, request, caller);
			case "run":
				return this.runCommand(workspace, request, caller);
			case "signal": {
				const pane = this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`シグナル ${request.signal} を送る (${pane.program.command} へ)`,
				);
				await (await this.ports.ptys(ws)).signal(pane.id, request.signal);
				return done(
					`${pane.id} の前面で動くものに ${request.signal} を送りました。`,
					pane.id,
				);
			}
		}
	}

	private answer(
		request: Extract<PaneRequest, { kind: "answer" }>,
		caller: PaneCaller,
	): PaneAnswer {
		if (caller.actor.kind !== "person")
			throw new Error(
				"質問に答えるのはマスターだけです (自分のターミナルか、ウィンドウで)。",
			);
		const waiting = this.waiting.get(request.ask);
		if (waiting === undefined)
			throw new Error(
				`待っている質問 ${request.ask} はありません (pane asks で一覧できます)。`,
			);
		if (waiting.cliRefusal !== undefined) throw new Error(waiting.cliRefusal);
		if (!waiting.words.includes(request.answer))
			throw new Error(
				`${request.answer} は ${request.ask} の答えではありません。答えは ${waiting.words.join(", ")} です。`,
			);
		waiting.settle(request.answer);
		return {
			message: `Answered ${request.ask}: ${request.answer}.`,
			data: { ask: request.ask, answer: request.answer },
			output: false,
		};
	}

	/**
	 * What `term capture` shows of a pane: its PTY's text, each line's
	 * trailing blanks and the blank lines at the end left off, and only the
	 * last `lines` asked for.
	 */
	private async capture(
		workspaceId: string,
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		ansi: boolean,
	): Promise<string> {
		const { screen } = await (
			await this.ports.ptys(workspaceId)
		).text(id, range, ansi);
		const lines = screen
			.replace(/\n$/u, "")
			.split("\n")
			.map((line) => line.replace(/\s+$/u, ""));
		while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
		const kept = typeof range === "object" ? lines.slice(-range.lines) : lines;
		return kept.join("\n");
	}

	/** A pane whose program runs: what `term` types into and signals. */
	private live(pane: Pane): Pane & { readonly program: PaneProgram } {
		const program = programOf(pane);
		if (program.dead)
			throw new Error(
				`${pane.id} のプログラムは終わっていて (${endText(program)})、送っても読むものがありません。`,
			);
		return { ...pane, program };
	}

	/** A pane just opened: the caller's, touched by it, and said by its id. */
	private async opened(
		workspace: NamedWorkspace,
		id: string,
		caller: PaneCaller,
		how: "split" | "tab",
	): Promise<PaneAnswer> {
		const owner = actorKey(caller.actor);
		const pane = (await this.panesOf(workspace)).find((one) => one.id === id);
		if (pane === undefined)
			throw new Error(
				"新しいペーンは読む前に終わりました (コマンドがすぐ終了したかもしれません)。",
			);
		if (owner !== undefined)
			this.ports.owners.setOwner(workspace.id, pane.id, owner);
		this.touch(workspace, pane, caller);
		return {
			message: `${pane.id}: 新しい${how === "split" ? "ペーン" : "タブ"} (${pane.program?.command ?? pane.of})。`,
			data: { pane: pane.id, tab: pane.tab },
			output: false,
		};
	}

	private async list(
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		// An empty Workspace is an answer, not a failure: no panes.
		const panes = await this.allPanes(workspace);
		const mine = actorKey(caller.actor);
		const tabs = [...new Set(panes.map((pane) => pane.tab))].sort(
			(a, b) => a - b,
		);
		const described = panes.map((pane) => {
			const tabPanes = panes.filter((one) => one.tab === pane.tab);
			const owner = this.ports.owners.owner(pane.id);
			const program = pane.program;
			return {
				id: pane.id,
				kind: pane.of,
				page: pane.page,
				label: pane.label,
				dimmed: pane.rendering.kind === "dimmed",
				tab: pane.tab,
				where: paneWhere(pane, tabPanes),
				onScreen: pane.tabActive,
				focused: pane.tabActive && pane.active,
				zoomed: pane.zoomed,
				bound: pane.bound ?? null,
				locked: pane.locked === true,
				broadcast: pane.broadcast === true,
				fixed: pane.fixed === true,
				width: pane.width,
				height: pane.height,
				command: program?.command ?? null,
				argv: program?.argv ?? null,
				title: program?.title ?? null,
				cwd: program?.cwd ?? null,
				dead: program?.dead ?? false,
				exitStatus: program?.exitStatus ?? null,
				exitSignal: program?.exitSignal ?? null,
				owner: owner ?? "person",
				yours: owner === mine || (mine === undefined && owner === undefined),
				mayAct: this.mayAct(caller, workspace.id, pane),
			};
		});
		const access = this.ports.terminalAccess(workspace.id);
		const lines = [
			`${workspace.name}: ${panes.length === 0 ? "ペーンなし (pane tab new でターミナルを始められます)" : `タブ ${String(tabs.length)} 個`}。エージェントのターミナルへのアクセス: ${terminalAccessLabel(access)} (${terminalAccessOf(access).reach})`,
		];
		for (const tab of tabs) {
			const inTab = described.filter((pane) => pane.tab === tab);
			lines.push(
				`t${String(tab)}${inTab[0]?.onScreen === true ? " (表示中)" : ""}${inTab.some((pane) => pane.broadcast) ? " (ブロードキャスト: 1 つのターミナルへの入力がすべてに送られる)" : ""}`,
			);
			for (const pane of inTab)
				lines.push(
					`  ${pane.id}  ${pane.where.padEnd(13)} ${pane.focused ? "*" : " "} ${paneLine(panes.find((p) => p.id === pane.id)!).padEnd(24)}${pane.fixed ? " (サイズ固定)" : ""} ${pane.cwd ?? ""}  ${pane.yours ? "あなたのもの" : this.ownerText(this.ports.owners.owner(pane.id))}${!pane.yours && pane.mayAct ? " (あなたに共有)" : ""}`,
				);
		}
		return {
			message: lines.join("\n"),
			data: {
				workspaceId: workspace.id,
				tabs: tabs.length,
				terminalAccess: access,
				panes: described,
			},
			output: true,
		};
	}

	private async wait(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "wait" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.ports.layout;
		const first = this.find(
			request.pane,
			await this.panesOf(workspace),
			caller,
			workspace,
		);
		programOf(first);
		const until = this.clock.now() + request.timeoutSeconds * 1000;
		const pattern =
			request.until.kind === "text"
				? new RegExp(request.until.pattern, "mu")
				: undefined;
		let last: string | undefined;
		let quietSince = this.clock.now();
		for (;;) {
			if (caller.gone?.aborted === true)
				throw new Error("頼んだコマンドがなくなりました。");
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === first.id,
			);
			if (request.until.kind === "exit") {
				const program = pane === undefined ? undefined : programOf(pane);
				if (program === undefined || program.dead)
					return {
						message: `${first.id} は終わりました${program === undefined ? " (閉じました)" : ` (${endText(program)})`}。`,
						data: {
							pane: first.id,
							ended: true,
							exitStatus: program?.exitStatus ?? null,
							exitSignal: program?.exitSignal ?? null,
						},
						output: true,
					};
			} else {
				if (pane === undefined)
					throw new Error(`${first.id} は待っている間に閉じました。`);
				const text = await this.capture(workspace.id, pane.id, "screen", false);
				if (pattern !== undefined) {
					const found = pattern.exec(text);
					if (found !== null)
						return {
							message: `${first.id} shows ${JSON.stringify(found[0])}.`,
							data: { pane: first.id, match: found[0] },
							output: true,
						};
				} else if (request.until.kind === "idle") {
					if (text !== last) {
						last = text;
						quietSince = this.clock.now();
					} else if (
						this.clock.now() - quietSince >=
						request.until.seconds * 1000
					)
						return {
							message: `${first.id} は ${String(request.until.seconds)} 秒静かです。`,
							data: { pane: first.id, idle: true },
							output: true,
						};
				}
			}
			if (this.clock.now() >= until)
				throw new Error(
					`${String(request.timeoutSeconds)} 秒待ちましたが、${first.id} は${
						request.until.kind === "exit"
							? "まだ動いています"
							: request.until.kind === "text"
								? `まだ /${request.until.pattern}/ を表示していません`
								: "まだ静かになっていません"
					} (--timeout で長くできます)。`,
				);
			await this.clock.sleep(POLL_MS);
		}
	}

	private async runCommand(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "run" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.ports.layout;
		await this.panesOf(workspace);
		const terminal: NewTerminal = {
			command: request.command,
			...(request.cwd === undefined ? {} : { cwd: request.cwd }),
			// Kept until read: its last screen and exit status are the answer.
			keep: true,
		};
		const what: PaneWhat = { kind: "new", of: "terminal", terminal };
		const grant = await this.consentToRun(
			caller,
			workspace,
			what,
			"新しいタブ",
		);
		const opened = await this.opened(
			workspace,
			await port.newTab(workspace.id, { focus: false, what }),
			caller,
			"tab",
		);
		if (grant) this.grantOpened(caller, workspace, opened);
		const id = (opened.data as { pane: string }).pane;
		if (request.detach)
			return {
				message: `${id}: ${request.command.join(" ")} を自分のタブで動かしています (term capture ${id}、term wait ${id} --exit、pane close ${id})。`,
				data: { pane: id, detached: true },
				output: true,
			};
		const until = this.clock.now() + request.timeoutSeconds * 1000;
		for (;;) {
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === id,
			);
			if (pane === undefined)
				throw new Error(
					`${id} はコマンドが終わる前に閉じたので、出力はもうありません。`,
				);
			const program = programOf(pane);
			if (program.dead) {
				const output = trimEnd(
					await this.capture(workspace.id, pane.id, "all", false),
				);
				if (!request.keep) {
					// Its command ended: nothing of it is lost.
					await port.close(workspace.id, [id], false);
					this.ports.owners.forget(id);
				}
				return {
					message: `${output}\n[${endText(program)}${request.keep ? `。${id} として残しました` : ""}]`,
					data: {
						pane: request.keep ? id : null,
						output,
						exitStatus: program.exitStatus ?? null,
						exitSignal: program.exitSignal ?? null,
					},
					output: true,
				};
			}
			if (caller.gone?.aborted === true || this.clock.now() >= until)
				throw new Error(
					`${request.command.join(" ")} は ${String(request.timeoutSeconds)} 秒たっても ${id} で動いています (term wait ${id} --exit、term capture ${id}、pane close ${id})。`,
				);
			await this.clock.sleep(POLL_MS);
		}
	}
}

// --- small things ----------------------------------------------------------

/**
 * Whether what a new pane runs was put to the person (`consentToRun`): then
 * it is made as they allowed it, not read again from its pane of origin.
 */
function consented(caller: PaneCaller, what: PaneWhat): boolean {
	return (
		actorKey(caller.actor) !== undefined &&
		what.kind === "new" &&
		(what.terminal?.command.length ?? 0) > 0
	);
}

function withStdin<R extends PaneRequest>(
	request: R,
	stdin: string | undefined,
): R {
	if (request.kind !== "type" && request.kind !== "paste") return request;
	if (request.text !== "-") return request;
	if (stdin === undefined)
		throw new Error(
			"- は標準入力からテキストを読みますが、何もパイプで渡されていません。",
		);
	return {
		...request,
		text: request.kind === "type" ? stdin.replace(/\n$/u, "") : stdin,
	};
}

/**
 * Where a new terminal starts: `--cwd`, read against the asking command's
 * folder when relative; else that folder, when the command ran on the
 * Workspace's machine; else the terminal's own default.
 */
export function terminalFolder(
	requested: string | undefined,
	caller: PaneCaller,
	workspace: NamedWorkspace,
): string | undefined {
	const here =
		caller.cwd !== undefined &&
		(caller.machine === undefined || caller.machine === workspace.machine)
			? caller.cwd
			: undefined;
	if (requested === undefined) return here;
	if (posix.isAbsolute(requested)) return requested;
	if (here === undefined)
		throw new Error(
			`--cwd ${requested}: 相対パスには頼んだコマンド自身のフォルダ (${workspace.name} のマシンの) が要ります。絶対パスで渡してください。`,
		);
	return posix.join(here, requested);
}

function withFolder<R extends PaneRequest>(
	request: R,
	caller: PaneCaller,
	workspace: NamedWorkspace,
): R {
	switch (request.kind) {
		case "split":
		case "tab-new": {
			if (request.page.kind !== "terminal") return request;
			const cwd = terminalFolder(request.page.cwd, caller, workspace);
			const { cwd: _given, ...rest } = request.page;
			return {
				...request,
				page: { ...rest, ...(cwd === undefined ? {} : { cwd }) },
			} as unknown as R;
		}
		case "run": {
			const cwd = terminalFolder(request.cwd, caller, workspace);
			const { cwd: _given, ...rest } = request;
			return { ...rest, ...(cwd === undefined ? {} : { cwd }) } as unknown as R;
		}
		default:
			return request;
	}
}

function sized(spec: SizeSpec, now: number): PaneSize {
	switch (spec.kind) {
		case "cells":
			return { cells: spec.cells };
		case "percent":
			return { percent: spec.percent };
		case "step":
			return { cells: Math.max(1, now + spec.cells) };
	}
}

function moveText(to: MoveTo): string {
	if (typeof to === "object" && "beside" in to)
		return `${to.side} of ${to.beside}`;
	if (typeof to === "object")
		return to.side === undefined
			? `タブ ${String(to.tab)} に`
			: `タブ ${String(to.tab)} の ${to.side} の端に`;
	if (to === "new-tab") return "自分のタブに";
	return (DIRECTIONS as readonly string[]).includes(to) ? `${to} の端に` : to;
}

function endText(program: PaneProgram): string {
	if (program.exitSignal !== undefined) return `${program.exitSignal} で終了`;
	if (program.exitStatus !== undefined)
		return `終了 ${String(program.exitStatus)}`;
	return "終了";
}

/** What runs in a pane whose page is a program in a terminal; throws for another. */
function programOf(pane: Pane): PaneProgram {
	if (pane.program === undefined)
		throw new Error(
			`${pane.id} は ${KIND_LABELS[pane.of]} (${pane.of}) で、ターミナルのプログラムではありません。term はターミナルのペーンに使ってください。`,
		);
	return pane.program;
}

/** What `pane list` says a pane shows: its program, or its kind and label. */
function paneLine(pane: Pane): string {
	const program = pane.program;
	if (program === undefined)
		return `${pane.of}: ${pane.label}${pane.rendering.kind === "dimmed" ? ` (${pane.rendering.at} に表示)` : ""}`;
	return program.dead
		? `(終了: ${endText(program)})`
		: (program.argv ?? program.command);
}

function visible(text: string): string {
	const shown = JSON.stringify(text);
	return shown.length > 80 ? `${shown.slice(0, 77)}…"` : shown;
}

function trimEnd(text: string): string {
	return text.replace(/\s+$/u, "");
}

function done(message: string, pane?: string): PaneAnswer {
	return {
		message,
		data: pane === undefined ? { ok: true } : { ok: true, pane },
		output: false,
	};
}

function asksAnswer(asks: readonly PendingAsk[]): PaneAnswer {
	return {
		message:
			asks.length === 0
				? "待っている質問はありません。"
				: asks
						.map(
							(ask) =>
								`${ask.id}  ${ask.who} → ${ask.pane}: ${ask.what}  (${ask.cliRefusal ?? `pane answer ${ask.id} ${ask.words.join("|")}`})`,
						)
						.join("\n"),
		data: { asks },
		output: true,
	};
}

/** Where a new pane goes, said as the picker's title says it. */
/**
 * A pane as the person reads it in a question: what its tab calls it
 * (`model/pageLabel.ts`, the facts main publishes), never its id.
 */
function paneName(pane: Pane): string {
	return `「${pane.label === "" ? KIND_LABELS[pane.of] : pane.label}」`;
}

function directionWord(direction: Direction): string {
	switch (direction) {
		case "left":
			return "左";
		case "right":
			return "右";
		case "up":
			return "上";
		case "down":
			return "下";
	}
}
