/**
 * What the tests of `pane` and `term` share: a layout that notes what it was
 * asked, a clock, and who asks.
 */

import type { Page, PageKind } from "../../model/page.js";
import type { IntoTab, MoveTo, TabPlace } from "../../model/layoutTree.js";
import {
	NO_PAGES,
	pagesById,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import type { Clock } from "../../model/clock.js";
import { HandClock } from "../../model/clock.testKit.js";
import { workspaceRoot } from "../../model/location.js";
import {
	anAgentId,
	aNumberedAgentId,
	aNumberedPaneId,
	aPageId,
	aPtyId,
	aSplitId,
	aTabId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import type { PageId, PaneId, PtyId, SplitId, TabId } from "../../model/ids.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { PickAnswer, QuickPickRequestWire } from "../../ipc/quickPick.js";
import { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import {
	type LayoutNode,
	type LayoutTab,
	switched,
	type SwitchWord,
} from "../../model/layoutShape.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { ASK_TIMEOUT_MS } from "../questions/questions.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { type OwnedPages, PaneOwners } from "./owners.js";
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
	type PageEntry,
	type NewPageStart,
} from "./ports.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { contextOf } from "./terminalPages.js";

export const W = aWorkspaceId("w1");
export const ALPHA: NamedWorkspace = {
	id: W,
	name: "alpha",
	root: workspaceRoot("/w"),
	machine: THIS_MACHINE,
	scratch: false,
};

/** The panes there are unless a test says others, and one more. */
export const LEFT = aNumberedPaneId(1);
export const RIGHT = aNumberedPaneId(2);
export const THIRD = aNumberedPaneId(3);
/** The Agent that asks (`agent`), and one it started. */
export const A1 = aNumberedAgentId(1);
export const A2 = aNumberedAgentId(2);

/** A short name for each pane, as the acts write it down (`%1`). */
export const NAMES = new Map<PaneId, string>();

/** What `pane` puts in a pane it is told no page of. */
export const pageIn = (id: PaneId): PageId => aPageId(`page-${id}`);
export const ptyIn = (id: PaneId): PtyId => aPtyId(`pty-${id}`);
export const tabAt = (place: number): TabId => aTabId(`tab-${String(place)}`);

export function pane(
	id: PaneId,
	name: string,
	rect: { left: number; top: number; width: number; height: number },
	more: Partial<Omit<Pane, "program" | "tabId">> = {},
	program: Partial<PaneProgram> = {},
): Pane {
	NAMES.set(id, name);
	const command = program.command ?? "zsh";
	return {
		id,
		page: { id: pageIn(id), content: { kind: "terminal", ptyId: ptyIn(id) } },
		label: `${command} · w`,
		tabPlace: 0,
		tabId: tabAt(more.tabPlace ?? 0),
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

const leafOf = ({ id, page }: Pane): LayoutNode => ({
	kind: "pane",
	id,
	pageId: page.id,
	coveredIds: [],
});

/** A tree that holds `panes` in their tabs, those of one side by side. */
function treeOf(panes: readonly Pane[]): WorkspacePages {
	const [first] = panes;
	if (first === undefined) return NO_PAGES;
	const byPlace = panes.toSorted((a, b) => a.tabPlace - b.tabPlace);
	return {
		pages: pagesById(panes.map(({ page }) => page)),
		layout: {
			tabs: [...Map.groupBy(byPlace, (one) => one.tabId)].map(
				([id, held]): LayoutTab => ({
					id,
					root:
						held.length === 1
							? leafOf(held[0]!)
							: {
									kind: "split",
									id: aSplitId(`split-${id}`),
									axis: "row",
									children: held.map((one) => ({
										node: leafOf(one),
										weight: 1,
									})),
								},
					focusedId: (held.find((one) => one.active) ?? held[0]!).id,
				}),
			),
			activeId: (panes.find((one) => one.tabActive) ?? first).tabId,
		},
	};
}

const plainStart = (kind: PageKind): NewPageStart => {
	switch (kind) {
		case "terminal":
			return { kind, terminal: { command: [], keep: false } };
		case "agent":
			return { kind, agent: {} };
		case "editor":
			return { kind, editor: {} };
		case "browser":
			return { kind };
		default:
			throw new Error(`no plain new ${kind}`);
	}
};

/** The page a new pane's `start` makes. */
function madeOf(paneId: PaneId, start: NewPageStart): Page {
	const id = pageIn(paneId);
	switch (start.kind) {
		case "terminal":
			return { id, content: { kind: "terminal", ptyId: ptyIn(paneId) } };
		case "agent":
			return { id, content: { kind: "agent", agentId: anAgentId("new") } };
		case "editor":
		case "browser":
			return { id, content: { kind: start.kind } };
	}
}

/** A new Agent of each profile, as the Agent kind's port offers them. */
export const PROFILES: readonly Variant[] = ["Claude", "Codex"].map(
	(label) => ({
		word: label.toLowerCase(),
		label: `新しいエージェント: ${label}`,
		english: `New Agent: ${label}`,
		start: { kind: "agent", agent: { profile: label.toLowerCase() } },
	}),
);

/**
 * Both ports, faked: the layout's panes in memory, and the PTY server
 * that runs them; every act written down, by the layout's name for the pane.
 */
export class FakePanes implements PaneLayout, NewPageKinds {
	readonly kinds: NewPageKinds = this;
	panes: Pane[] | undefined = [
		pane(
			LEFT,
			"%1",
			{ left: 0, top: 0, width: 80, height: 40 },
			{ active: true },
		),
		pane(RIGHT, "%2", {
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
	/** The pages the tree holds under another (a terminal an Editor window is over): no pane of `list`. */
	under: PageId[] = [];
	held() {
		return [...(this.panes ?? []).map((one) => one.page.id), ...this.under];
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
	makes: readonly PageKind[] = ["terminal"];
	things: PageEntry[] = [];
	/** The variants of the kinds that have several; the rest, their plain new one. */
	several: Partial<Record<PageKind, readonly Variant[]>> = {};
	async variants(): Promise<readonly Variant[]> {
		return this.makes.flatMap(
			(kind): readonly Variant[] =>
				this.several[kind] ?? [{ start: plainStart(kind) }],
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
	pages(_workspaceId: string): WorkspacePages;
	pages(_workspaceId: string, kind: PageKind): Promise<readonly PageEntry[]>;
	pages(
		_workspaceId: string,
		kind?: PageKind,
	): WorkspacePages | Promise<readonly PageEntry[]> {
		if (kind === undefined) return this.tree ?? treeOf(this.panes ?? []);
		return Promise.resolve(
			(this.panes ?? []).filter((one) => one.page.content.kind === kind),
		);
	}
	/** What each kind says another like a pane is; a kind with none shows the same page. */
	sames: Partial<Record<PageKind, (pane: Pane, tab: boolean) => PaneWhat>> = {
		terminal: (pane) => ({
			kind: "new",
			start: {
				kind: "terminal",
				terminal: {
					command: [],
					keep: false,
					...(pane.program === undefined ? {} : { cwd: pane.program.cwd }),
				},
			},
		}),
	};
	same(_workspaceId: string, pane: Pane, tab: boolean): PaneWhat {
		return (
			this.sames[pane.page.content.kind]?.(pane, tab) ?? {
				kind: "existing",
				page: pane.page,
			}
		);
	}
	/** The kinds whose page asks of its own close, and the pages asked about. */
	asksEnd: readonly PageKind[] = [];
	readonly askedEnd: PageId[] = [];
	askEnd(_workspaceId: string, pane: Pane): boolean {
		if (!this.asksEnd.includes(pane.page.content.kind)) return false;
		this.askedEnd.push(pane.page.id);
		return true;
	}
	/** By its kind. */
	closedAs: Partial<Record<PageKind, ClosedPageRecord>> = {};
	closed(_workspaceId: string, pane: Pane): ClosedPageRecord | undefined {
		return this.closedAs[pane.page.content.kind];
	}
	/** Where each kind's pane lives; a terminal's is its own folder, or the container. */
	contexts: Partial<Record<PageKind, PaneContext>> = {};
	context(_workspaceId: string, pane: Pane): PaneContext {
		const said = this.contexts[pane.page.content.kind];
		if (said !== undefined) return said;
		return contextOf(pane);
	}
	/** The tree as the layout says it; absent: one that holds `panes`. */
	tree: WorkspacePages | undefined;
	/** What was recorded of a new pane by the time its program starts. */
	atStart: ((paneId: PaneId) => void) | undefined;
	private add(what: PaneWhat, tabPlace: number, laid?: LaidOut): PaneId {
		const name = `%${String(this.next)}`;
		this.next += 1;
		const id = aNumberedPaneId(this.next);
		const rect = { left: 0, top: 41, width: 160, height: 10 };
		const terminal =
			what.kind === "new" && what.start.kind === "terminal"
				? what.start.terminal
				: undefined;
		const page = what.kind === "existing" ? what.page : madeOf(id, what.start);
		const { program, ...rest } = pane(
			id,
			name,
			rect,
			{ tabPlace, page },
			{ command: terminal?.command[0] ?? "zsh" },
		);
		const made: Pane =
			page.content.kind === "terminal"
				? { ...rest, program: program! }
				: { ...rest, label: page.content.kind };
		this.panes = [...(this.panes ?? []), made];
		laid?.(page);
		this.atStart?.(id);
		return id;
	}
	private said(what: PaneWhat): string {
		if (what.kind === "existing")
			return `${what.page.content.kind}:${what.page.id}`;
		const { start } = what;
		switch (start.kind) {
			case "terminal":
				return JSON.stringify(start.terminal);
			case "agent":
				return `new agent ${JSON.stringify(start.agent)}`;
			case "editor":
				return `new editor${start.editor.on?.kind === "file" ? ` ${start.editor.on.path}` : ""}`;
			case "browser":
				return "new browser";
		}
	}
	split(
		_w: string,
		of: PaneId,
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
	private placeOf(tabId: TabId): string {
		return tabId.replace("tab-", "");
	}
	selectTab(_w: string, tabId: TabId) {
		this.acts.push(`select-tab ${this.placeOf(tabId)}`);
		return Promise.resolve();
	}
	moveTab(_w: string, to: TabPlace) {
		this.acts.push(`move-tab ${JSON.stringify(to)}`);
		return Promise.resolve();
	}
	joinTab(_w: string, tabId: TabId, to: IntoTab) {
		this.acts.push(`join-tab ${this.placeOf(tabId)} ${JSON.stringify(to)}`);
		return Promise.resolve();
	}
	renameTab(_w: string, name: string) {
		this.acts.push(`rename-tab ${name}`);
		return Promise.resolve();
	}
	focus(_w: string, p: PaneId) {
		this.acts.push(`focus ${this.named(p)}`);
		return Promise.resolve();
	}
	go(_w: string, d: string) {
		this.acts.push(`go ${d}`);
		return Promise.resolve();
	}
	move(_w: string, p: PaneId, to: MoveTo) {
		this.acts.push(`move ${this.named(p)} ${JSON.stringify(to)}`);
		return Promise.resolve();
	}
	swap(_w: string, p: PaneId, other: PaneId) {
		this.acts.push(`swap ${this.named(p)} ${this.named(other)}`);
		return Promise.resolve();
	}
	rotate(_w: string, p: PaneId, reverse: boolean) {
		this.acts.push(`rotate ${this.named(p)}${reverse ? " back" : ""}`);
		return Promise.resolve();
	}
	resize(_w: string, p: PaneId, size: unknown) {
		this.acts.push(`resize ${this.named(p)} ${JSON.stringify(size)}`);
		return Promise.resolve();
	}
	divide(_w: string, split: SplitId, sizes: readonly number[]) {
		this.acts.push(`divide ${split} ${JSON.stringify(sizes)}`);
		return Promise.resolve();
	}
	equalize() {
		this.acts.push("equalize");
		return Promise.resolve();
	}
	broadcasting = false;
	broadcast(_w: string, tabId: TabId, to: SwitchWord) {
		this.broadcasting = switched(to, this.broadcasting);
		this.acts.push(`broadcast ${this.placeOf(tabId)} ${to}`);
		return Promise.resolve(this.broadcasting);
	}
	zoom(_w: string, p: PaneId) {
		this.acts.push(`zoom ${this.named(p)}`);
		return Promise.resolve();
	}
	fixed = false;
	fix(_w: string, p: PaneId, to: SwitchWord) {
		this.fixed = switched(to, this.fixed);
		this.acts.push(`fix ${this.named(p)} ${to}`);
		return Promise.resolve(this.fixed);
	}
	screen = "$ ";
	private named(id: PaneId): string {
		const pane = this.panes?.find((one) => one.id === id);
		if (pane === undefined) throw new Error(`no pane ${id}`);
		return NAMES.get(id) ?? id;
	}
	/** Each pane's refusal to end, as its kind would say it. */
	refusals = new Map<PaneId, EndLoss>();
	turnTo(_w: string, p: PaneId, to: PageId) {
		this.acts.push(`switch ${this.named(p)} ${to}`);
		return Promise.resolve();
	}
	detach(_w: string, p: PaneId) {
		this.acts.push(`detach ${this.named(p)}`);
		return Promise.resolve();
	}
	push(): Promise<PaneId> {
		return Promise.reject(new Error("FakePanes: push is not faked"));
	}
	holder(): Promise<PaneId | undefined> {
		return Promise.resolve(undefined);
	}
	/** Each close's `top`, in order. */
	tops: boolean[] = [];
	close(_w: string, ids: readonly PaneId[], force: boolean, top = false) {
		this.tops.push(top);
		const refused = force
			? []
			: ids.flatMap((id) => {
					const reason = this.refusals.get(id);
					return reason === undefined
						? []
						: [{ paneId: id, label: this.named(id), reason }];
				});
		if (refused.length > 0) return Promise.reject(new EndRefused(refused));
		for (const id of ids)
			this.acts.push(`close ${this.named(id)}${force ? " --force" : ""}`);
		this.panes = this.panes?.filter((one) => !ids.includes(one.id));
		return Promise.resolve();
	}
	private running(id: PtyId): PaneId {
		const pane = this.panes?.find(
			({ page: { content } }) =>
				content.kind === "terminal" && content.ptyId === id,
		);
		if (pane === undefined) throw new Error(`no PTY ${id}`);
		return pane.id;
	}
	/** The PTY server: only what `pane` and `term` reach. */
	readonly pty = {
		input: (id, input) => {
			const p = this.named(this.running(id));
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
			const gone = this.running(id);
			this.acts.push(`close ${this.named(gone)}`);
			this.panes = this.panes?.filter((one) => one.id !== gone);
			return Promise.resolve();
		},
		text: (id) => {
			this.acts.push(`capture ${this.named(this.running(id))}`);
			return Promise.resolve({ screen: this.screen, title: "" });
		},
		signal: (id, signal) => {
			this.acts.push(`signal ${this.named(this.running(id))} ${signal}`);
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
	answer?: (question: QuickPickRequestWire) => Promise<PickAnswer>,
) {
	const panes = new FakePanes();
	const clock = paneClock();
	const asked = questionsFor(answer, clock);
	const owned: OwnedPages = new Map();
	const shown: string[] = [];
	/** What the person closed, as it can be opened again. */
	const remembered: Parameters<PaneServicePorts["closed"]>[1][number][] = [];
	const anomalies: string[] = [];
	// What a terminal starts with: `[terminal] agent_access`'s default.
	let defaults: readonly TerminalGrant[] = ["read", "type"];
	const access = new GrantStore<TerminalGrant, PtyId>({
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
			ALPHA,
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
				[A1, "fix-login"],
				[A2, "write-docs"],
			]).get(id),
		agentIsOf: (id, caller) => id === A2 && caller === A1,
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
	actor: { kind: "agent", agentId: A1 },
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
/** The person's own hand in the window. */
export const own: PaneCaller = { ...person, own: true };
/** A caller that says it is the person's terminal, and is not known to be. */
export const unproven: PaneCaller = {
	actor: { kind: "person" },
	workspaceId: W,
	proof: { kind: "none", reason: "この devhub は外で動いています" },
};
export const outside: PaneCaller = {
	actor: { kind: "external", label: "claude-desktop" },
};
