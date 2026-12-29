/**
 * What the tests of `pane` and `term` share: a layout that notes what it was
 * asked, a clock, and who asks.
 */

import {
	kindPage,
	type PageName,
	type KindPage,
} from "../../model/pageKinds.js";
import type { Clock } from "../../model/clock.js";
import { HandClock } from "../../model/clock.testKit.js";
import { workspaceRoot } from "../../model/location.js";
import { aPageId, aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import type { PageId } from "../../model/pageId.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { QuickPickRequestWire } from "../../ipc/quickPick.js";
import { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import type { SwitchWord, WorkspaceLayout } from "../../model/layoutShape.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { ASK_TIMEOUT_MS } from "../questions/questions.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { type OwnedPanes, PaneOwners } from "./owners.js";
import type { PaneCaller } from "./paneCall.js";
import { PaneService, type PaneServicePorts } from "./paneService.js";
import {
	type EndLoss,
	EndRefused,
	type FreshWhat,
	type LaidOut,
	type NewPageKinds,
	type Pane,
	type PaneContext,
	type PaneLayout,
	type PaneProgram,
	type PaneWhat,
	type Variant,
	type ShowablePage,
} from "./ports.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { fakeOf } from "../../model/fake.testKit.js";

export const W = aWorkspaceId("w1");

/** A short name for each pane, as the acts write it down (`%1`). */
export const NAMES = new Map<string, string>();

export function pane(
	id: PageId,
	name: string,
	rect: { left: number; top: number; width: number; height: number },
	more: Partial<Omit<Pane, "program" | "of" | "page">> &
		(KindPage | { readonly of?: never }) = {},
	program: Partial<PaneProgram> = {},
): Pane {
	NAMES.set(id, name);
	const command = program.command ?? "zsh";
	return {
		id,
		of: "terminal",
		page: id,
		label: `${command} · w`,
		tab: 0,
		tabActive: true,
		active: false,
		zoomed: false,
		...rect,
		...more,
		program: {
			command,
			argv: undefined,
			title: "",
			cwd: "/w",
			tty: `/dev/pts/${id}`,
			running: command === "zsh" ? undefined : command,
			...program,
		},
	};
}

/** A new Agent of each profile, as the Agent kind's port offers them. */
export const PROFILES: readonly Variant[] = ["Claude", "Codex"].map(
	(label) => ({
		of: "agent",
		id: label.toLowerCase(),
		label: `新しいエージェント: ${label}`,
		english: `New Agent: ${label}`,
		what: {
			kind: "new",
			of: "agent",
			agent: { profile: label.toLowerCase() },
		},
	}),
);

/**
 * Both ports, faked: the layout's panes in memory, and the PTY server
 * that runs them; every act written down, by the layout's name for the pane.
 */
export class FakePanes implements PaneLayout, NewPageKinds {
	readonly kinds: NewPageKinds = this;
	lookOf(_workspaceId: string, of: Pane["of"]): Pane["of"] {
		return of;
	}
	panes: Pane[] | undefined = [
		pane(
			aPageId("rperson01"),
			"%1",
			{ left: 0, top: 0, width: 80, height: 40 },
			{ active: true },
		),
		pane(aPageId("rperson02"), "%2", {
			left: 81,
			top: 0,
			width: 79,
			height: 40,
		}),
	];
	acts: string[] = [];
	private next = 10;
	/** How many times the pages were read: a round trip each. */
	listed = 0;
	list() {
		this.listed += 1;
		return Promise.resolve(this.panes);
	}
	known() {
		return this.panes;
	}
	/** The panes the tree holds under another (a terminal an Editor window is over): no pane of `list`. */
	under: PageId[] = [];
	held() {
		return [...(this.panes ?? []).map((one) => one.id), ...this.under];
	}
	/** The panes as read just before a new page is made; absent: as known. */
	read: Pane[] | undefined;
	/** How many new pages waited for that reading. */
	readFirst = 0;
	private fresh(options: { what: PaneWhat; fresh?: FreshWhat }): PaneWhat {
		if (options.fresh !== undefined) this.readFirst += 1;
		return options.fresh?.(this.read ?? this.panes ?? []) ?? options.what;
	}
	/** The kinds a pane can be made of, and the things it can show again. */
	makes: readonly Pane["of"][] = ["terminal"];
	things: ShowablePage[] = [];
	makeable() {
		return this.makes;
	}
	/** The variants of the kinds that have several; the rest, their plain new one. */
	several: Partial<Record<Pane["of"], readonly Variant[]>> = {};
	async variants(): Promise<readonly Variant[]> {
		return this.makes.flatMap(
			(of): readonly Variant[] =>
				this.several[of] ?? [{ of, what: { kind: "new", of } }],
		);
	}
	/** What can be gone on with, or why it could not be read. */
	before: readonly Variant[] | Error | Promise<readonly Variant[]> = [];
	resumable(): Promise<readonly Variant[]> {
		if (this.before instanceof Promise) return this.before;
		return this.before instanceof Error
			? Promise.reject(this.before)
			: Promise.resolve(this.before);
	}
	showable() {
		return Promise.resolve(this.things);
	}
	/** What each kind says another like a pane is; a kind with none shows the same page. */
	sames: Partial<Record<Pane["of"], (pane: Pane, tab: boolean) => PaneWhat>> = {
		terminal: (pane) => ({
			kind: "new",
			of: "terminal",
			terminal: {
				command: [],
				keep: false,
				...(pane.program === undefined ? {} : { cwd: pane.program.cwd }),
			},
		}),
	};
	same(_workspaceId: string, pane: Pane, tab: boolean): PaneWhat {
		return (
			this.sames[pane.of]?.(pane, tab) ?? {
				kind: "existing",
				...kindPage(pane.of, pane.page),
			}
		);
	}
	/** The kinds whose page asks of its own close, and the pages asked about. */
	asksEnd: readonly Pane["of"][] = [];
	readonly askedEnd: PageName[] = [];
	askEnd(_workspaceId: string, pane: Pane): boolean {
		if (!this.asksEnd.includes(pane.of)) return false;
		this.askedEnd.push(pane.page);
		return true;
	}
	/** What opening a pane's page again needs, by its kind. */
	closedAs: Partial<Record<Pane["of"], ClosedPageRecord>> = {};
	closed(_workspaceId: string, pane: Pane): ClosedPageRecord | undefined {
		return this.closedAs[pane.of];
	}
	/** Where each kind's pane lives; a terminal's is its own folder, or the container. */
	contexts: Partial<Record<Pane["of"], PaneContext>> = {};
	context(_workspaceId: string, pane: Pane): PaneContext {
		const said = this.contexts[pane.of];
		if (said !== undefined) return said;
		if (pane.program === undefined) return {};
		return pane.program.container === true
			? { container: true }
			: { cwd: pane.program.cwd };
	}
	/** The tree as the layout says it; none unless a test gives one. */
	tree: WorkspaceLayout | undefined;
	current() {
		return this.tree;
	}
	/** What was recorded of a new pane by the time its program starts. */
	atStart: ((pane: string) => void) | undefined;
	private add(what: PaneWhat, tab: number, laid?: LaidOut): PageId {
		const name = `%${String(this.next)}`;
		this.next += 1;
		const id = aPageId(`rnew0000${String(this.next).slice(-1)}`);
		const rect = { left: 0, top: 41, width: 160, height: 10 };
		const made =
			what.of === "terminal"
				? pane(
						id,
						name,
						rect,
						{ tab },
						{
							command:
								what.kind === "new"
									? (what.terminal?.command[0] ?? "zsh")
									: "zsh",
						},
					)
				: (() => {
						const { program: _none, ...rest } = pane(aPageId(id), name, rect, {
							tab,
						});
						return {
							...rest,
							...kindPage(what.of, what.kind === "existing" ? what.page : id),
							label: what.of,
						};
					})();
		this.panes = [...(this.panes ?? []), made];
		laid?.(id);
		this.atStart?.(id);
		return id;
	}
	private said(what: PaneWhat): string {
		if (what.kind === "existing") return `${what.of}:${what.page}`;
		return what.of === "terminal"
			? JSON.stringify(what.terminal)
			: `new ${what.of}${what.editor?.file === undefined ? "" : ` ${what.editor.file.path}`}${what.agent === undefined ? "" : ` ${JSON.stringify(what.agent)}`}`;
	}
	split(
		_w: string,
		of: string,
		direction: string,
		options: { what: PaneWhat; fresh?: FreshWhat; laid?: LaidOut },
	) {
		const what = this.fresh(options);
		this.acts.push(`split ${this.named(of)} ${direction} ${this.said(what)}`);
		return Promise.resolve(this.add(what, 0, options.laid));
	}
	newTab(
		_w: string,
		options: { what: PaneWhat; fresh?: FreshWhat; laid?: LaidOut },
	) {
		const what = this.fresh(options);
		this.acts.push(`tab ${this.said(what)}`);
		return Promise.resolve(this.add(what, 1, options.laid));
	}
	selectTab(_w: string, tab: number | string) {
		this.acts.push(`select-tab ${String(tab)}`);
		return Promise.resolve();
	}
	moveTab(_w: string, to: number | string) {
		this.acts.push(`move-tab ${String(to)}`);
		return Promise.resolve();
	}
	joinTab(_w: string, tab: number, side: string, of: string | undefined) {
		this.acts.push(`join-tab ${String(tab)} ${side} ${of ?? "-"}`);
		return Promise.resolve();
	}
	renameTab(_w: string, name: string) {
		this.acts.push(`rename-tab ${name}`);
		return Promise.resolve();
	}
	focus(_w: string, p: string) {
		this.acts.push(`focus ${this.named(p)}`);
		return Promise.resolve();
	}
	go(_w: string, d: string) {
		this.acts.push(`go ${d}`);
		return Promise.resolve();
	}
	move(_w: string, p: string, to: unknown) {
		this.acts.push(`move ${this.named(p)} ${JSON.stringify(to)}`);
		return Promise.resolve();
	}
	swap(_w: string, p: string, other: string) {
		this.acts.push(`swap ${this.named(p)} ${this.named(other)}`);
		return Promise.resolve();
	}
	rotate(_w: string, p: string, reverse: boolean) {
		this.acts.push(`rotate ${this.named(p)}${reverse ? " back" : ""}`);
		return Promise.resolve();
	}
	resize(_w: string, p: string, size: unknown) {
		this.acts.push(`resize ${this.named(p)} ${JSON.stringify(size)}`);
		return Promise.resolve();
	}
	equalize() {
		this.acts.push("equalize");
		return Promise.resolve();
	}
	broadcasting = false;
	broadcast(_w: string, tab: number | undefined, to: SwitchWord) {
		this.broadcasting = to === "toggle" ? !this.broadcasting : to === "on";
		this.acts.push(
			`broadcast ${tab === undefined ? "screen" : String(tab)} ${to}`,
		);
		return Promise.resolve(this.broadcasting);
	}
	zoom(_w: string, p: string) {
		this.acts.push(`zoom ${this.named(p)}`);
		return Promise.resolve();
	}
	fixed = false;
	fix(_w: string, p: string, to: SwitchWord) {
		this.fixed = to === "toggle" ? !this.fixed : to === "on";
		this.acts.push(`fix ${this.named(p)} ${to}`);
		return Promise.resolve(this.fixed);
	}
	screen = "$ ";
	private named(id: string): string {
		const pane = this.panes?.find((one) => one.id === id);
		if (pane === undefined) throw new Error(`no PTY ${id}`);
		return NAMES.get(id) ?? id;
	}
	/** Each pane's refusal to end, as its kind would say it. */
	refusals = new Map<string, EndLoss>();
	retarget(_w: string, p: string, page: string) {
		this.acts.push(`switch ${this.named(p)} ${page}`);
		return Promise.resolve();
	}
	detach(_w: string, p: string) {
		this.acts.push(`detach ${this.named(p)}`);
		return Promise.resolve();
	}
	push(): Promise<PageId> {
		return Promise.reject(new Error("FakePanes: push is not faked"));
	}
	holder(): Promise<PageId | undefined> {
		return Promise.resolve(undefined);
	}
	/** Each close's `top`, in order. */
	tops: boolean[] = [];
	close(_w: string, ids: readonly PageId[], force: boolean, top = false) {
		this.tops.push(top);
		const refused = force
			? []
			: ids.flatMap((id) => {
					const reason = this.refusals.get(id);
					return reason === undefined
						? []
						: [{ pane: id, label: this.named(id), reason }];
				});
		if (refused.length > 0) return Promise.reject(new EndRefused(refused));
		for (const id of ids)
			this.acts.push(`close ${this.named(id)}${force ? " --force" : ""}`);
		this.panes = this.panes?.filter((one) => !ids.includes(one.id));
		return Promise.resolve();
	}
	/** The PTY server: only what `pane` and `term` reach. */
	readonly pty = {
		input: (id, input) => {
			const p = this.named(id);
			if (input.kind === "keys")
				this.acts.push(`keys ${p} ${input.keys.map((key) => key).join(" ")}`);
			else if (input.kind === "text" || input.kind === "paste")
				this.acts.push(
					`${input.kind === "text" ? "type" : "paste"} ${p} ${JSON.stringify(input.text)}`,
				);
			else throw new Error(`pane/term sent ${input.kind}`);
			return Promise.resolve();
		},
		kill: (id) => {
			const p = this.named(id);
			this.acts.push(`close ${p}`);
			this.panes = this.panes?.filter((one) => one.id !== id);
			return Promise.resolve();
		},
		text: (id) => {
			this.acts.push(`capture ${this.named(id)}`);
			return Promise.resolve({ screen: this.screen, title: "" });
		},
		signal: (id, signal) => {
			this.acts.push(`signal ${this.named(id)} ${signal}`);
			return Promise.resolve();
		},
	} satisfies Pick<PtyServer, "input" | "kill" | "text" | "signal">;
}

/** What waits a moment has waited it at once; a question's time is up when the test says. */
function paneClock(): Clock & { timeOut(): void } {
	const hand = new HandClock(1_000);
	return {
		now: hand.now,
		after: (ms, run) => {
			if (ms === ASK_TIMEOUT_MS) return hand.after(ms, run);
			hand.jump(ms);
			run();
			return () => undefined;
		},
		timeOut: () => {
			hand.advance(ASK_TIMEOUT_MS);
		},
	};
}

export function setup(
	answer?: (question: QuickPickRequestWire) => Promise<number | string>,
) {
	const panes = new FakePanes();
	const clock = paneClock();
	const asked = questionsFor(answer, clock);
	const owned: OwnedPanes = new Map();
	const shown: string[] = [];
	/** What the person closed, as it can be opened again. */
	const remembered: Parameters<PaneServicePorts["closed"]>[1][number][] = [];
	const anomalies: string[] = [];
	// What a terminal starts with: `[terminal] agent_access`'s default.
	let defaults: readonly TerminalGrant[] = ["read", "type"];
	const access = new GrantStore<TerminalGrant, PageId>({
		defaults: () => defaults,
	});
	const pty = fakeOf<PtyServer>("PtyServer", panes.pty);
	const service = new PaneService({
		layout: panes,
		ptys: () => Promise.resolve(pty),
		owners: new PaneOwners({
			value: owned,
			changedAtOnce: () => undefined,
		}),
		workspaces: () => [
			{
				id: W,
				name: "alpha",
				root: workspaceRoot("/w"),
				machine: THIS_MACHINE,
				scratch: false,
			},
			{
				id: aWorkspaceId("w2"),
				name: "beta",
				root: workspaceRoot("/b"),
				machine: machineOfHost("box"),
				scratch: false,
			},
		],
		// `/linked/w` is `/w` by another spelling (a symlink on the way).
		canonicalPath: (path) =>
			Promise.resolve(path === "/linked/w" ? "/w" : path),
		viewedWorkspace: () => W,
		agentName: (id) =>
			new Map([
				[anAgentId("a1"), "fix-login"],
				[anAgentId("a2"), "write-docs"],
			]).get(id),
		agentIsOf: (id, caller) => id === "a2" && caller === "a1",
		touched: () => undefined,
		free: () => Promise.resolve(),
		closed: (_workspaceId, pages) => {
			remembered.push(...pages);
		},
		terminalAccess: access,
		anomaly: (message) => {
			anomalies.push(message);
		},
		showPage: async (workspaceId, page, focus) => {
			shown.push(`${workspaceId} ${page} ${String(focus)}`);
		},
		questions: asked.questions,
		clock,
	});
	return {
		panes,
		clock,
		/** Each question as the window drew it. */
		questions: asked.drawn,
		register: asked.questions,
		service,
		shown,
		remembered,
		anomalies,
		closed: asked.taken,
		saved: () => owned,
		/** The grants every terminal the person has not set holds. */
		setDefaults: (to: readonly TerminalGrant[]) => {
			defaults = to;
		},
		access,
	};
}

export const agent: PaneCaller = {
	actor: { kind: "agent", agentId: anAgentId("a1") },
	workspaceId: W,
	machine: THIS_MACHINE,
	cwd: "/w/sub",
};
/** The person, from a terminal of DevHub's that only they have used. */
export const person: PaneCaller = {
	actor: { kind: "person" },
	workspaceId: W,
	proof: { kind: "terminal" },
};
/** A caller that says it is the person's terminal, and is not known to be. */
export const unproven: PaneCaller = {
	actor: { kind: "person" },
	workspaceId: W,
	proof: { kind: "none", reason: "この devhub は外で動いています" },
};
export const outside: PaneCaller = {
	actor: { kind: "external", label: "claude-desktop" },
};
