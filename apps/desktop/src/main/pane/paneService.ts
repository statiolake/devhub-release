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
	type Direction,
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
import type {
	KeyStroke,
	NewTerminal,
	PaneSize,
	TerminalLayout,
	TerminalPane,
} from "./ports.js";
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
	/** The id of the pane the asking command runs in (`self`, its `DEVHUB_PANE`). */
	readonly selfPane?: string;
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
}

export interface PaneAnswer {
	readonly message: string;
	readonly data: unknown;
}

/** One question to the person, in the window. */
export interface PaneQuestion {
	readonly title: string;
	readonly question: string;
	readonly rows: readonly string[];
}

export interface PaneServicePorts {
	/** Where the panes are, and the calls that place them. */
	readonly layout: TerminalLayout;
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
	/** The right area: show one of a Workspace's pages there, or hide it. */
	showPage(
		workspaceId: string,
		page: "terminal" | "browser" | "editor",
		focus: boolean,
	): void;
	hidePages(): boolean;
	/**
	 * Put a question up in the window: the row chosen (0 first), -1 when it
	 * was closed without one. `close` takes it down unanswered.
	 */
	ask(question: PaneQuestion): {
		readonly answer: Promise<number>;
		close(): void;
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

const ASK_ROWS = [
	"許可 (今回だけ)",
	"許可 (このペインはこの相手に任せる)",
	"拒否",
];
const ANSWER_ROW: Readonly<Record<AskAnswer, number>> = {
	once: 0,
	pane: 1,
	deny: 2,
};

/** A question waiting for the person (`pane asks`). */
export interface PendingAsk {
	readonly id: string;
	readonly who: string;
	readonly workspaceId: string;
	readonly pane: string;
	readonly what: string;
	/** ms since the epoch. */
	readonly since: number;
}

interface Waiting extends PendingAsk {
	settle(answer: AskAnswer): void;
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
					`${spelled}: a terminal has no Cmd key (C- is Control, M- is Alt)`,
				);
			if (parts.name === "Char" || parts.name === "Commit")
				throw new Error(`${spelled} is no key to press`);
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
			return { message: text, data: { help: text } };
		}
		if (read.kind !== "run") throw new Error(read.message);
		return this.run(read.invocation, caller);
	}

	/** One invocation, read already (the `:` line's). */
	async run(invocation: Invocation, caller: PaneCaller): Promise<PaneAnswer> {
		this.checkCaller(caller);
		const request = paneRequest(invocation);
		if ("error" in request) throw new Error(request.error);
		// The questions and the right area are the window's, not a Workspace's.
		if (request.kind === "asks") return asksAnswer(this.pendingAsks());
		if (request.kind === "answer") return this.answer(request, caller);
		if (request.kind === "hide") {
			const hidden = this.ports.hidePages();
			return {
				message: hidden
					? "The right area is hidden."
					: "The right area was not shown.",
				data: { hidden },
			};
		}
		const workspace = this.workspaceFor(workspaceOf(invocation), caller);
		return this.perform(
			withFolder(withStdin(request, caller.stdin), caller, workspace),
			workspace,
			caller,
		);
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
				"this needs --workspace <w>: this devhub does not run in DevHub, so there is no Workspace to default to.",
			);
		const viewed = this.ports.viewedWorkspace();
		if (viewed === undefined)
			throw new Error("no Workspace is on screen: give --workspace <w>.");
		return findWorkspace(all, viewed, undefined);
	}

	private async panesOf(
		workspace: NamedWorkspace,
	): Promise<readonly TerminalPane[]> {
		const panes = await this.ports.layout.list(workspace.id);
		if (panes === undefined || panes.length === 0)
			throw new Error(
				`${workspace.name} has no terminal yet: 'pane show terminal' starts it.`,
			);
		this.ports.owners.keepOnly(
			workspace.id,
			panes.map((pane) => pane.id),
		);
		return panes;
	}

	private find(
		selector: PaneSelector,
		panes: readonly TerminalPane[],
		caller: PaneCaller,
	): TerminalPane {
		switch (selector.kind) {
			case "id": {
				const pane = panes.find((one) => one.id === selector.id);
				if (pane === undefined)
					throw new Error(
						`there is no pane ${selector.id} in this Workspace's terminal ('pane list' lists them).`,
					);
				return pane;
			}
			case "focused": {
				const pane = panes.find((one) => one.tabActive && one.active);
				if (pane === undefined) throw new Error("no pane has the keyboard.");
				return pane;
			}
			case "self": {
				const pane =
					caller.selfPane === undefined
						? undefined
						: panes.find((one) => one.id === caller.selfPane);
				if (pane === undefined)
					throw new Error(
						caller.actor.kind === "agent"
							? "self: an Agent's own pane is not a pane of the terminal; give a pane's id, or 'term run' / 'pane split' one of your own."
							: "self: this devhub does not run in a pane of this Workspace's terminal.",
					);
				return pane;
			}
			case "position": {
				const tabPanes = panes.filter((one) =>
					selector.tab === undefined ? one.tabActive : one.tab === selector.tab,
				);
				if (tabPanes.length === 0)
					throw new Error(`there is no tab ${String(selector.tab)}.`);
				const matches = tabPanes.filter(
					(one) => paneWhere(one, tabPanes) === selector.where,
				);
				if (matches.length === 1) return matches[0]!;
				const places = tabPanes
					.map((one) => `${one.id} ${paneWhere(one, tabPanes)}`)
					.join(", ");
				throw new Error(
					matches.length === 0
						? `no pane is ${selector.where} there: ${places}.`
						: `${selector.where} names ${String(matches.length)} panes; use an id: ${places}.`,
				);
			}
		}
	}

	// --- who may ---------------------------------------------------------

	/** An owner record as the person reads it: an Agent by its Sidebar name. */
	private ownerText(owner: string | undefined): string {
		if (owner === undefined) return "the person";
		const [kind, ...rest] = owner.split(":");
		const name = rest.join(":");
		if (kind !== "agent") return `${name} (outside DevHub)`;
		const known = this.ports.agentName(name);
		return known === undefined
			? `an Agent DevHub does not know (${name})`
			: `Agent ${known}`;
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
			`devhub --tell pane/term came from Agent ${id}, which DevHub does not have (DEVHUB_ORIGIN names it): it is treated as an Agent, so it asks before acting in the person's panes.`,
		);
	}

	private mayAct(caller: PaneCaller, pane: TerminalPane): boolean {
		const key = actorKey(caller.actor);
		if (key === undefined) return true;
		return this.ports.owners.allows(pane.id, key);
	}

	/** Go on when the caller may; else ask the person; throws on no. */
	private async permit(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: TerminalPane,
		what: string,
	): Promise<void> {
		if (this.mayAct(caller, pane)) return;
		const key = actorKey(caller.actor)!;
		const who = this.ownerText(key);
		const answer = await this.ask(caller, {
			who,
			workspaceId: workspace.id,
			pane: pane.id,
			what,
			question: `${who} が ${workspace.name} のペイン ${pane.id} (${pane.command}, ${this.ownerText(this.ports.owners.owner(pane.id))}のもの) で次を行おうとしています: ${what}`,
		});
		if (answer === "pane") this.ports.owners.grant(workspace.id, pane.id, key);
		if (answer === "deny")
			throw new Error(
				`the person did not allow it (${what} in their pane ${pane.id}); ask them, or use a pane of your own ('term run', 'pane split').`,
			);
	}

	private async ask(
		caller: PaneCaller,
		ask: {
			readonly who: string;
			readonly workspaceId: string;
			readonly pane: string;
			readonly what: string;
			readonly question: string;
		},
	): Promise<AskAnswer> {
		const id = `q${String(this.nextAsk++)}`;
		let settle!: (answer: AskAnswer) => void;
		const settled = new Promise<AskAnswer>((resolve) => {
			settle = resolve;
		});
		let done = false;
		const waiting: Waiting = {
			id,
			who: ask.who,
			workspaceId: ask.workspaceId,
			pane: ask.pane,
			what: ask.what,
			since: this.clock.now(),
			settle: (answer) => {
				if (done) return;
				done = true;
				this.waiting.delete(id);
				settle(answer);
			},
		};
		this.waiting.set(id, waiting);
		const onGone = () => {
			waiting.settle("deny");
		};
		caller.gone?.addEventListener("abort", onGone);
		const timer = this.clock.sleep(ASK_TIMEOUT_MS).then(() => {
			waiting.settle("deny");
		});
		void timer;
		// One question in the window at a time: a second would replace the first.
		const shown = this.asking.then(async () => {
			if (done) return;
			let modal: ReturnType<PaneServicePorts["ask"]>;
			try {
				modal = this.ports.ask({
					title: `${ask.who} の操作の確認 (${id})`,
					question: `${ask.question}\nCLI からは: devhub --tell pane answer ${id} once|pane|deny`,
					rows: ASK_ROWS,
				});
			} catch {
				// No window to ask in: nobody can say yes.
				waiting.settle("deny");
				return;
			}
			void settled.then(() => {
				modal.close();
			});
			const row = await Promise.race([modal.answer, settled.then(() => -1)]);
			waiting.settle(
				row === ANSWER_ROW.once
					? "once"
					: row === ANSWER_ROW.pane
						? "pane"
						: "deny",
			);
		});
		this.asking = shown.catch(() => undefined);
		const answer = await settled;
		caller.gone?.removeEventListener("abort", onGone);
		return answer;
	}

	// --- doing it --------------------------------------------------------

	private async perform(
		request: Exclude<PaneRequest, { kind: "asks" | "answer" | "hide" }>,
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.ports.layout;
		const ws = workspace.id;
		const mine = actorKey(caller.actor);
		const one = async (selector: PaneSelector) =>
			this.find(selector, await this.panesOf(workspace), caller);
		switch (request.kind) {
			case "list":
				return this.list(workspace, caller);
			case "show":
				this.ports.showPage(ws, request.page, request.focus);
				return {
					message: `${workspace.name}'s ${request.page} is on screen.`,
					data: { workspaceId: ws, page: request.page, focus: request.focus },
				};
			case "split": {
				if (request.resident.kind !== "terminal")
					throw new Error(
						`--${request.resident.kind}: only a terminal can be a pane yet; the Editor, the browser, an Agent and an extension's page join the layout in a later step (docs/decisions/layout.md).`,
					);
				const panes = await this.panesOf(workspace);
				const of = this.find(request.of, panes, caller);
				const size: PaneSize | undefined =
					request.size === undefined
						? undefined
						: request.size.kind === "percent"
							? { percent: request.size.percent }
							: { cells: (request.size as { cells: number }).cells };
				const id = await port.split(ws, of.id, request.direction, {
					...(size === undefined ? {} : { size }),
					focus: request.focus,
					terminal: request.resident,
				});
				return this.opened(workspace, id, mine, "split");
			}
			case "tab-new": {
				await this.panesOf(workspace);
				const id = await port.newTab(ws, {
					focus: request.focus,
					terminal: request.resident,
				});
				return this.opened(workspace, id, mine, "tab");
			}
			case "tab-select":
				await this.panesOf(workspace);
				await port.selectTab(ws, request.tab);
				return done(`Tab ${String(request.tab)} is on screen.`);
			case "tab-move":
				await this.panesOf(workspace);
				await port.moveTab(ws, request.to);
				return done(`The tab on screen is tab ${String(request.to)} now.`);
			case "focus": {
				const pane = await one(request.pane);
				await port.focus(ws, pane.id);
				return done(`${pane.id} has the keyboard.`, pane.id);
			}
			case "go":
				await this.panesOf(workspace);
				await port.go(ws, request.direction);
				return done(`The keyboard went ${request.direction}.`);
			case "move": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					`ペインを動かす (${moveText(request.to)})`,
				);
				await port.move(ws, pane.id, request.to);
				return done(`${pane.id} moved ${moveText(request.to)}.`, pane.id);
			}
			case "resize": {
				const pane = await one(request.pane);
				await this.permit(caller, workspace, pane, "ペインの大きさを変える");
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
				const panes = await this.panesOf(workspace);
				for (const pane of panes.filter((p) => p.tabActive))
					if (!this.mayAct(caller, pane)) {
						await this.permit(
							caller,
							workspace,
							pane,
							"タブのペインを等分する",
						);
						break;
					}
				await port.equalize(ws);
				return done("The panes of the tab on screen are equal.");
			}
			case "zoom": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					"ペインをタブいっぱいにする / 戻す",
				);
				await port.zoom(ws, pane.id);
				return done(
					pane.zoomed
						? `${pane.id} is back in its place.`
						: `${pane.id} fills its tab.`,
					pane.id,
				);
			}
			case "close": {
				const pane = await one(request.pane);
				await this.permit(
					caller,
					workspace,
					pane,
					`ペインを閉じる (${pane.command} が終わる)`,
				);
				await (await this.ports.ptys(ws)).kill(pane.id);
				await port.closed(ws, pane.id);
				this.ports.owners.forget(pane.id);
				return done(`${pane.id} is closed.`, pane.id);
			}
			case "share": {
				if (caller.actor.kind !== "person")
					throw new Error("only the person shares their pane.");
				if (this.ports.agentName(request.with) === undefined)
					throw new Error(
						`there is no Agent ${request.with} ('devhub --tell agents' lists them).`,
					);
				const pane = await one(request.pane);
				this.ports.owners.grant(ws, pane.id, `agent:${request.with}`);
				return done(
					`${this.ownerText(`agent:${request.with}`)} may run and stop things in ${pane.id}.`,
					pane.id,
				);
			}
			case "type": {
				const pane = await this.live(await one(request.pane));
				if (!plainText(request.text))
					await this.permit(
						caller,
						workspace,
						pane,
						`制御文字を含む文字を打つ: ${visible(request.text)}`,
					);
				await (
					await this.ports.ptys(ws)
				).input(pane.id, { kind: "text", text: request.text });
				return done(`Typed into ${pane.id}.`, pane.id);
			}
			case "keys": {
				const pane = await this.live(await one(request.pane));
				const keys = keyStrokes(request.keys);
				if (keys.length === 0) throw new Error("keys takes at least one key.");
				const risky = keys.filter((key) => !harmless(key));
				if (risky.length > 0)
					await this.permit(
						caller,
						workspace,
						pane,
						`キーを押す: ${keys.map((key) => key.spelled).join(" ")}`,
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
				const pane = await this.live(await one(request.pane));
				if (!plainText(request.text.replace(/\t/gu, "")))
					await this.permit(
						caller,
						workspace,
						pane,
						`改行や制御文字を含む文字を貼り付ける: ${visible(request.text)}`,
					);
				await (
					await this.ports.ptys(ws)
				).input(pane.id, { kind: "paste", text: request.text });
				return done(`Pasted into ${pane.id}.`, pane.id);
			}
			case "capture": {
				const pane = await one(request.pane);
				const text = await this.capture(
					ws,
					pane.id,
					request.range,
					request.ansi,
				);
				return { message: text, data: { pane: pane.id, text } };
			}
			case "wait":
				return this.wait(workspace, request, caller);
			case "run":
				return this.runCommand(workspace, request, caller);
			case "signal": {
				const pane = await this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`シグナル ${request.signal} を送る (${pane.command} へ)`,
				);
				await (await this.ports.ptys(ws)).signal(pane.id, request.signal);
				return done(
					`Sent ${request.signal} to what runs in front in ${pane.id}.`,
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
				"only the person answers a question: from their own terminal, or in the window.",
			);
		const waiting = this.waiting.get(request.ask);
		if (waiting === undefined)
			throw new Error(
				`there is no question ${request.ask} waiting ('pane asks' lists them).`,
			);
		waiting.settle(request.answer);
		return {
			message: `Answered ${request.ask}: ${request.answer}.`,
			data: { ask: request.ask, answer: request.answer },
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

	private async live(pane: TerminalPane): Promise<TerminalPane> {
		if (pane.dead)
			throw new Error(
				`${pane.id}'s program has ended (${endText(pane)}): nothing reads what is sent to it.`,
			);
		return pane;
	}

	/** A pane just opened: the caller's, and said by its id. */
	private async opened(
		workspace: NamedWorkspace,
		id: string,
		owner: string | undefined,
		how: "split" | "tab",
	): Promise<PaneAnswer> {
		const pane = (await this.panesOf(workspace)).find((one) => one.id === id);
		if (pane === undefined)
			throw new Error(
				"the new pane ended before it could be read (its command exited at once?).",
			);
		if (owner !== undefined)
			this.ports.owners.setOwner(workspace.id, pane.id, owner);
		return {
			message: `${pane.id}: a new ${how === "split" ? "pane" : "tab"} (${pane.command}).`,
			data: { pane: pane.id, tab: pane.tab },
		};
	}

	private async list(
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const panes = await this.panesOf(workspace);
		const mine = actorKey(caller.actor);
		const tabs = [...new Set(panes.map((pane) => pane.tab))].sort(
			(a, b) => a - b,
		);
		const described = panes.map((pane) => {
			const tabPanes = panes.filter((one) => one.tab === pane.tab);
			const owner = this.ports.owners.owner(pane.id);
			return {
				id: pane.id,
				tab: pane.tab,
				where: paneWhere(pane, tabPanes),
				onScreen: pane.tabActive,
				focused: pane.tabActive && pane.active,
				zoomed: pane.zoomed,
				width: pane.width,
				height: pane.height,
				command: pane.command,
				argv: pane.argv ?? null,
				title: pane.title,
				cwd: pane.cwd,
				dead: pane.dead,
				exitStatus: pane.exitStatus ?? null,
				exitSignal: pane.exitSignal ?? null,
				owner: owner ?? "person",
				yours: owner === mine || (mine === undefined && owner === undefined),
				mayAct: this.mayAct(caller, pane),
			};
		});
		const lines = [`${workspace.name}: ${String(tabs.length)} tab(s)`];
		for (const tab of tabs) {
			const inTab = described.filter((pane) => pane.tab === tab);
			lines.push(
				`t${String(tab)}${inTab[0]?.onScreen === true ? " (on screen)" : ""}`,
			);
			for (const pane of inTab)
				lines.push(
					`  ${pane.id}  ${pane.where.padEnd(13)} ${pane.focused ? "*" : " "} ${(pane.dead ? `(ended: ${endText(panes.find((p) => p.id === pane.id)!)})` : (pane.argv ?? pane.command)).padEnd(24)} ${pane.cwd}  ${pane.yours ? "yours" : this.ownerText(this.ports.owners.owner(pane.id))}${!pane.yours && pane.mayAct ? " (shared with you)" : ""}`,
				);
		}
		return {
			message: lines.join("\n"),
			data: { workspaceId: workspace.id, tabs: tabs.length, panes: described },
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
		);
		const until = this.clock.now() + request.timeoutSeconds * 1000;
		const pattern =
			request.until.kind === "text"
				? new RegExp(request.until.pattern, "mu")
				: undefined;
		let last: string | undefined;
		let quietSince = this.clock.now();
		for (;;) {
			if (caller.gone?.aborted === true)
				throw new Error("the asking command went away.");
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === first.id,
			);
			if (request.until.kind === "exit") {
				if (pane === undefined || pane.dead)
					return {
						message: `${first.id} ended${pane === undefined ? " and closed" : ` (${endText(pane)})`}.`,
						data: {
							pane: first.id,
							ended: true,
							exitStatus: pane?.exitStatus ?? null,
							exitSignal: pane?.exitSignal ?? null,
						},
					};
			} else {
				if (pane === undefined)
					throw new Error(`${first.id} closed while waiting.`);
				const text = await this.capture(workspace.id, pane.id, "screen", false);
				if (pattern !== undefined) {
					const found = pattern.exec(text);
					if (found !== null)
						return {
							message: `${first.id} shows ${JSON.stringify(found[0])}.`,
							data: { pane: first.id, match: found[0] },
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
							message: `${first.id} has been quiet for ${String(request.until.seconds)} s.`,
							data: { pane: first.id, idle: true },
						};
				}
			}
			if (this.clock.now() >= until)
				throw new Error(
					`waited ${String(request.timeoutSeconds)} s and ${first.id} still ${
						request.until.kind === "exit"
							? "runs"
							: request.until.kind === "text"
								? `does not show /${request.until.pattern}/`
								: "is not quiet"
					} (--timeout gives it longer).`,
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
		const opened = await this.opened(
			workspace,
			await port.newTab(workspace.id, {
				focus: false,
				terminal,
			}),
			actorKey(caller.actor),
			"tab",
		);
		const id = (opened.data as { pane: string }).pane;
		if (request.detach)
			return {
				message: `${id}: ${request.command.join(" ")} runs in a tab of its own ('term capture ${id}', 'term wait ${id} --exit', 'pane close ${id}').`,
				data: { pane: id, detached: true },
			};
		const until = this.clock.now() + request.timeoutSeconds * 1000;
		for (;;) {
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === id,
			);
			if (pane === undefined)
				throw new Error(
					`${id} closed before its command ended: its output is gone.`,
				);
			if (pane.dead) {
				const output = trimEnd(
					await this.capture(workspace.id, pane.id, "all", false),
				);
				if (!request.keep) {
					await (await this.ports.ptys(workspace.id)).kill(id);
					await port.closed(workspace.id, id);
					this.ports.owners.forget(id);
				}
				return {
					message: `${output}\n[${endText(pane)}${request.keep ? `; kept as ${id}` : ""}]`,
					data: {
						pane: request.keep ? id : null,
						output,
						exitStatus: pane.exitStatus ?? null,
						exitSignal: pane.exitSignal ?? null,
					},
				};
			}
			if (caller.gone?.aborted === true || this.clock.now() >= until)
				throw new Error(
					`${request.command.join(" ")} still runs after ${String(request.timeoutSeconds)} s, in ${id} ('term wait ${id} --exit', 'term capture ${id}', 'pane close ${id}').`,
				);
			await this.clock.sleep(POLL_MS);
		}
	}
}

// --- small things ----------------------------------------------------------

function withStdin<R extends PaneRequest>(
	request: R,
	stdin: string | undefined,
): R {
	if (request.kind !== "type" && request.kind !== "paste") return request;
	if (request.text !== "-") return request;
	if (stdin === undefined)
		throw new Error("- reads the text from stdin, and nothing was piped in.");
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
			`--cwd ${requested}: a relative folder needs the asking command's own, on ${workspace.name}'s machine; give an absolute one.`,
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
			if (request.resident.kind !== "terminal") return request;
			const cwd = terminalFolder(request.resident.cwd, caller, workspace);
			const { cwd: _given, ...rest } = request.resident;
			return {
				...request,
				resident: { ...rest, ...(cwd === undefined ? {} : { cwd }) },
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

function moveText(
	to: Direction | "new-tab" | { readonly tab: number },
): string {
	if (typeof to === "object") return `into tab ${String(to.tab)}`;
	if (to === "new-tab") return "to a tab of its own";
	return (DIRECTIONS as readonly string[]).includes(to)
		? `to the ${to} edge`
		: to;
}

function endText(pane: TerminalPane): string {
	if (pane.exitSignal !== undefined) return `ended by ${pane.exitSignal}`;
	if (pane.exitStatus !== undefined) return `exit ${String(pane.exitStatus)}`;
	return "ended";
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
	};
}

function asksAnswer(asks: readonly PendingAsk[]): PaneAnswer {
	return {
		message:
			asks.length === 0
				? "No question is waiting."
				: asks
						.map(
							(ask) =>
								`${ask.id}  ${ask.who} → ${ask.pane}: ${ask.what}  (pane answer ${ask.id} once|pane|deny)`,
						)
						.join("\n"),
		data: { asks },
	};
}
