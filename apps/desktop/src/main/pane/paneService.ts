/**
 * `pane` and `term` run (`docs/decisions/layout.md`, step 1): one line —
 * from the `:` command line, a key binding or `devhub --tell` — read
 * against the declarations (`model/paneCommands.ts`), its panes found
 * (`panesNow.ts`), whether its caller may do it decided (`paneRights.ts`),
 * and done through the narrow port (`ports.ts`) that holds the processes.
 * What makes a pane is `newPanes.ts`, what acts in a terminal
 * `terminalCommands.ts`; what arranges panes is here.
 */

import type { PageId } from "../../model/pageId.js";
import type { PaneSize } from "../../model/layoutPlaces.js";
import type { Clock } from "../../model/clock.js";
import {
	CLOSE_ANSWERS,
	closeAnswers,
	closeFacts,
	closeHeading,
	closeSays,
} from "../../model/closing.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import {
	helpText,
	type Invocation,
	readArgs,
} from "../../model/commandLine.js";
import {
	grantLabel,
	grantsOrigin,
	type HeldGrants,
	type TerminalGrant,
} from "../../model/grants.js";
import { type MoveTo, swapPartner } from "../../model/layoutTree.js";
import { pageKindWords } from "../../model/pageKinds.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
import {
	type CloseScope,
	PANE_GIVES,
	type PaneCommandName,
	paneDeclaration,
	paneRequest,
	type PaneRequest,
	type PaneSelector,
	type SizeSpec,
	workspaceOf,
} from "../../model/paneCommands.js";
import { Refusal } from "../../model/refusal.js";
import { terminalAccessLine } from "../../model/terminalAccess.js";
import {
	findWorkspace,
	type NamedWorkspace,
	noDefaultWorkspace,
	workspaceNameAsRead,
} from "../../model/workspaceNames.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { type Questions, THE_PERSON } from "../questions/questions.js";
import { NewPanes, readApart, withFolder } from "./newPanes.js";
import type { PaneOwners } from "./owners.js";
import {
	done,
	onMachine,
	type PaneAnswer,
	type PaneCaller,
	refuseUnproven,
} from "./paneCall.js";
import { paneList } from "./paneList.js";
import { type AskRow, Declined, PaneQuestions } from "./paneQuestions.js";
import { PaneRights } from "./paneRights.js";
import { moveText, paneName } from "./paneWords.js";
import { PanesNow } from "./panesNow.js";
import { panesTold } from "./panesTold.js";
import {
	closesOf,
	type EndRefusal,
	EndRefused,
	type Pane,
	type PaneLayout,
} from "./ports.js";
import {
	isTerminalRequest,
	TerminalCommands,
	withStdin,
} from "./terminalCommands.js";
import { type MachineId, THIS_MACHINE } from "../../model/machineId.js";

export interface PaneServicePorts {
	/** Where the panes are, and the calls that pane them. */
	readonly layout: PaneLayout;
	/** The PTY server of the Workspace's machine: what runs in its panes. */
	ptys(workspaceId: string): Promise<PtyServer>;
	readonly owners: PaneOwners;
	/** Every open Workspace, for `--workspace` and the default. */
	workspaces(): readonly NamedWorkspace[];
	/** `path` canonical on `machine` (`cli/canonical.ts`), as far as it exists. */
	canonicalPath(path: string, machine: MachineId): Promise<string>;
	/** The Workspace on screen, for the person's lines. */
	viewedWorkspace(): string | undefined;
	/** What the Sidebar calls this Agent; undefined when DevHub has none. */
	agentName(agentId: string): string | undefined;
	/** `PaneRightsPorts.agentIsOf`. */
	agentIsOf(agentId: string, caller: string): boolean;
	/** Something that should not happen, said where the person looks. */
	anomaly(message: string): void;
	/**
	 * What each terminal lets anyone but the person do with it, by its
	 * pane's id (`GrantStore`, `model/terminalAccess.ts`): the one fact the
	 * gate (`mayAct`) reads: `defaults()`, `[terminal] agent_access`, with what
	 * the person set on that terminal over it. What a terminal that ended
	 * held is not this service's to drop: a pane ends in more ways than
	 * through it, and the store is kept to the terminals in the trees
	 * wherever the trees change (`PaneTerminals.forgetEnded`).
	 */
	readonly terminalAccess: {
		grants(pane: string): readonly TerminalGrant[];
		held(pane: string): HeldGrants<TerminalGrant>;
		defaults(): readonly TerminalGrant[];
		set(pane: string, grant: TerminalGrant, on: boolean): void;
		reset(pane: string): void;
	};
	/**
	 * Agent `agentId` acts on a pane's page: named it, or opened it
	 * (`AppModel.touchPage`, which the pane's look is drawn from).
	 */
	touched(workspaceId: string, pane: Pane, agentId: string): void;
	/**
	 * Show one of a Workspace's pages: its tree, its browser's tab in front
	 * or its Editor at their panes (`PagesShown.showWorkspacePage`).
	 */
	showPage(
		workspaceId: string,
		page: "terminal" | "browser" | "editor",
		focus: boolean,
	): Promise<void>;
	/** The person closed these pages by their own hand: each can be opened again. */
	closed(
		workspaceId: string,
		pages: readonly {
			readonly page: ClosedPageRecord;
			readonly label: string;
			readonly tab: number;
		}[],
	): void;
	/** Every question DevHub puts to the person (`questions/questions.ts`). */
	readonly questions: Pick<Questions, "act" | "put" | "standing" | "answer">;
	readonly clock?: Clock;
}

/**
 * The question before closing what would lose or stop something (the person's
 * own close): a confirmation, so the window draws it as a dialog whose Cancel
 * is the row that refuses.
 */
function closeQuestion(
	panes: readonly Pane[],
	refusals: readonly EndRefusal[],
) {
	const closes = closesOf(refusals);
	const { saves, close } = closeAnswers(closes);
	const [only] = panes;
	const says = closeSays(closes);
	const rows: readonly AskRow<"save" | "close" | "cancel">[] = [
		...(saves === false
			? []
			: [
					{
						word: "save" as const,
						label: CLOSE_ANSWERS.save,
						english: "Save and Close",
						...(saves === "alternative" ? { alternative: true as const } : {}),
					},
				]),
		{
			word: "close",
			label: close,
			english: saves === false ? "Close" : "Close Without Saving",
			destroys: true,
		},
		{
			word: "cancel",
			label: CLOSE_ANSWERS.keep,
			english: "Cancel",
			refuses: true,
		},
	];
	return {
		question: [
			closeHeading(
				panes.length === 1 && only !== undefined ? only.label : panes.length,
			),
			...(says === "" ? [] : [says]),
		].join("\n"),
		facts: { more: closeFacts(closes) },
		rows,
	};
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
	pane: PageId,
): PageId | undefined {
	return layout === undefined ? undefined : swapPartner(layout, pane);
}

export class PaneService {
	/** Who may do what in a pane, and whose each is. */
	readonly rights: PaneRights;
	private readonly questions: PaneQuestions;
	private readonly panes: PanesNow;
	private readonly newPanes: NewPanes;
	private readonly terminals: TerminalCommands;

	constructor(private readonly ports: PaneServicePorts) {
		this.questions = new PaneQuestions(ports.questions);
		this.rights = new PaneRights({ ...ports, questions: this.questions });
		this.panes = new PanesNow(ports);
		const parts = {
			...ports,
			questions: this.questions,
			rights: this.rights,
			panes: this.panes,
		};
		this.newPanes = new NewPanes(parts);
		this.terminals = new TerminalCommands({
			...parts,
			newPanes: this.newPanes,
		});
	}

	/**
	 * Before a command acts on Agents in the person's place
	 * (`PaneRights.permitOverAgents`), from any machine they are on.
	 */
	async permitOverAgents(
		asking: PaneCaller,
		agents: readonly {
			readonly workspace: NamedWorkspace;
			readonly agentId: string;
		}[],
		what: (names: string) => string,
		how: "ends" | "over",
	): Promise<void> {
		this.rights.checkCaller(asking);
		await this.rights.permitOverAgents(
			this.questions.of(asking),
			agents.map(({ workspace, agentId }) => ({
				workspace,
				agentId,
				pane: this.ports.layout
					.known(workspace.id)
					?.find((one) => one.of === "agent" && one.page === agentId),
			})),
			what,
			how,
		);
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
		if (read.kind !== "run") throw new Refusal(read.message);
		return this.run(read.invocation, caller);
	}

	/** One invocation, read already (the `:` line's). */
	async run(invocation: Invocation, asking: PaneCaller): Promise<PaneAnswer> {
		this.rights.checkCaller(asking);
		const asked = this.questions.of(asking);
		const request = paneRequest(invocation);
		if ("error" in request) throw new Refusal(request.error);
		// The questions are the window's, not a Workspace's.
		if (request.kind === "asks") return this.questions.asks();
		if (request.kind === "answer") return this.questions.answer(request, asked);
		const named = workspaceOf(invocation);
		const workspace = this.workspaceFor(
			named === undefined
				? undefined
				: await workspaceNameAsRead(this.ports.workspaces(), named, (path) =>
						this.ports.canonicalPath(path, asked.machine ?? THIS_MACHINE),
					),
			asked,
		);
		const caller = onMachine(asked, workspace.machine);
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

	// --- the Workspace and its panes ------------------------------------

	private workspaceFor(
		named: string | undefined,
		caller: PaneCaller,
	): NamedWorkspace {
		const all = this.ports.workspaces();
		if (named !== undefined) return findWorkspace(all, named, caller.machine);
		if (caller.workspaceId !== undefined)
			return findWorkspace(all, caller.workspaceId, undefined);
		if (caller.actor.kind === "agent") throw noDefaultWorkspace("unknown");
		if (caller.actor.kind === "external") throw noDefaultWorkspace("outside");
		const viewed = this.ports.viewedWorkspace();
		if (viewed === undefined) throw noDefaultWorkspace("screen");
		return findWorkspace(all, viewed, undefined);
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
		// Read before they go: afterwards nobody knows what they showed.
		const closed =
			caller.own === true ? this.closedPages(workspace.id, panes) : [];
		try {
			await this.ports.layout.close(workspace.id, ids, force, top, alone);
		} catch (failure: unknown) {
			if (!(failure instanceof EndRefused) || caller.own !== true)
				throw failure;
			const [only] = panes;
			if (
				only !== undefined &&
				panes.length === 1 &&
				failure.refusals.length === 1 &&
				this.ports.layout.kinds.askEnd(workspace.id, only)
			)
				throw new Declined(
					`${only.id} を閉じてよいか、マスターに尋ねています。まだ何も閉じていません。`,
				);
			const word = await this.questions.pick<"save" | "close" | "cancel">(
				caller,
				{
					who: THE_PERSON,
					workspaceId: workspace.id,
					about: ids.join(" "),
					what: "閉じると失われるか止まるものがあるペーンを閉じる",
					title: `${workspace.name}: ペーンを閉じる`,
					...closeQuestion(panes, failure.refusals),
				},
			);
			if (word === "cancel")
				throw new Declined(
					"何も閉じていません。マスターはペーンを残しました。",
				);
			// One of them may have ended while the question stood.
			const known = this.ports.layout.known(workspace.id) ?? panes;
			const there = ids.filter((id) => known.some((pane) => pane.id === id));
			const close = (forced: boolean) =>
				this.ports.layout.close(workspace.id, there, forced, top, alone);
			if (word === "close") await close(true);
			else {
				for (const { reason } of failure.refusals)
					await reason.unsaved?.save?.();
				// Not forced: what was changed since, or not written, is not lost.
				// What the person was told stops does.
				await close(false).catch((left: unknown) => {
					if (
						!(left instanceof EndRefused) ||
						left.refusals.some(
							({ pane, reason }) =>
								reason.unsaved !== undefined ||
								!failure.refusals.some((told) => told.pane === pane),
						)
					)
						throw left;
					return close(true);
				});
			}
		}
		for (const id of ids) this.ports.owners.forget(id);
		this.ports.closed(workspace.id, closed);
	}

	/**
	 * What opening the pages of `panes` again needs. A page comes back as a
	 * tab: where its tab was when the whole tab goes, else after that tab.
	 */
	private closedPages(workspaceId: string, panes: readonly Pane[]) {
		const all = this.ports.layout.known(workspaceId) ?? panes;
		return panes.flatMap((pane) => {
			const page = this.ports.layout.kinds.closed(workspaceId, pane);
			if (page === undefined) return [];
			const gone = all
				.filter((one) => one.tab === pane.tab)
				.every((one) => panes.some((each) => each.id === one.id));
			return [{ page, label: pane.label, tab: gone ? pane.tab - 1 : pane.tab }];
		});
	}

	// --- doing it --------------------------------------------------------

	private async perform(
		request: Exclude<PaneRequest, { kind: "asks" | "answer" }>,
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		if (isTerminalRequest(request))
			return this.terminals.perform(request, workspace, caller);
		const port = this.ports.layout;
		const ws = workspace.id;
		// What arranges panes reads the tree, which is DevHub's own and at
		// hand, so a key is answered in the next frame; what reads or writes a
		// pane's page (its program, its screen) reads the pages, a round trip
		// to their backends (`terminalCommands.ts`, `access`).
		const panesOf =
			request.kind === "access"
				? () => this.panes.panesOf(workspace)
				: () => this.panes.shown(workspace);
		const one = async (selector: PaneSelector) =>
			this.panes.find(selector, await panesOf(), caller, workspace);
		switch (request.kind) {
			case "list":
				// An empty Workspace is an answer, not a failure: no panes.
				return paneList(
					{ ...this.ports, rights: this.rights },
					workspace,
					await this.panes.allPanes(workspace),
					caller,
				);
			case "split":
				return this.newPanes.split(workspace, request, caller);
			case "tab-new":
				return this.newPanes.tab(workspace, request, caller);
			case "show":
				await this.ports.showPage(ws, request.page, request.focus);
				return {
					message: `${workspace.name} の ${request.page} を表示しました。`,
					data: { workspaceId: ws, page: request.page, focus: request.focus },
					output: false,
				};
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
				const panes = await this.panes.panesOf(workspace);
				const of = request.of === undefined ? undefined : await one(request.of);
				// Its panes all move: each is asked for as a move is.
				for (const pane of panes.filter((p) => p.tab === request.tab))
					await this.rights.permit(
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
				const labelOf = (pane: Pane) =>
					`タブ ${String(pane.tab)}: ${paneName(pane)}`;
				const told = panesTold(panes, labelOf, workspace.root);
				const id = await this.questions.pick(caller, {
					who: this.rights.asker(caller),
					workspaceId: ws,
					what,
					title: `${workspace.name}: ${what}`,
					question: `${workspace.name} のタブとペーン`,
					rows: readApart(
						panes.map((pane) => {
							const detail = told.get(pane.id);
							return {
								word: pane.id,
								label: labelOf(pane),
								of: port.kinds.lookOf(ws, pane.of, pane.page),
								...(detail === undefined ? {} : { detail }),
							};
						}),
					),
				});
				await port.focus(ws, id);
				return done(`${id} にキーボードを渡しました。`, id);
			}
			case "move-choose": {
				const pane = await one(request.pane);
				const panes = await panesOf();
				const tabs = [...new Set(panes.map((each) => each.tab))]
					.filter((tab) => tab !== pane.tab)
					.sort((a, b) => a - b);
				const what = `${paneName(pane)}の移動先のタブを選ぶ`;
				const word = await this.questions.pick(caller, {
					who: this.rights.asker(caller),
					workspaceId: ws,
					about: pane.id,
					what,
					title: `${workspace.name}: ${what}`,
					question: `${workspace.name} の${paneName(pane)}を移すタブ`,
					rows: [
						...tabs.map((tab) => {
							const held = panes.filter((each) => each.tab === tab);
							return {
								word: `t${String(tab)}`,
								label: `タブ ${String(tab)}: ${held.map(paneName).join(" ")}`,
								of: port.kinds.lookOf(ws, held[0]!.of, held[0]!.page),
							};
						}),
						{ word: "new-tab", label: "新しいタブ", english: "New Tab" },
					],
				});
				const to: MoveTo =
					word === "new-tab" ? "new-tab" : { tab: Number(word.slice(1)) };
				await this.rights.permit(
					caller,
					workspace,
					pane,
					`ペーンを${moveText(to)}動かす`,
				);
				await port.move(ws, pane.id, to);
				return done(`${pane.id} を${moveText(to)}動かしました。`, pane.id);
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
				await this.rights.permit(
					caller,
					workspace,
					pane,
					`ペーンを${moveText(to)}動かす`,
				);
				await port.move(ws, pane.id, to);
				return done(`${pane.id} を${moveText(to)}動かしました。`, pane.id);
			}
			case "swap": {
				const pane = await one(request.pane);
				const partner =
					request.with === undefined
						? layoutPartner(port.current(ws), pane.id)
						: (await one(request.with)).id;
				if (partner === undefined)
					throw new Refusal(
						`${pane.id} はタブに 1 つだけです。入れ替える相手を --with で指定してください。`,
					);
				const other = await one({ kind: "id", id: partner });
				await this.rights.permit(caller, workspace, pane, "ペーンを入れ替える");
				await this.rights.permit(
					caller,
					workspace,
					other,
					"ペーンを入れ替える",
				);
				await port.swap(ws, pane.id, other.id);
				return done(`${pane.id} と ${other.id} を入れ替えました。`, pane.id);
			}
			case "rotate": {
				const pane = await one(request.pane);
				await this.rights.permit(caller, workspace, pane, "ペーンを回す");
				await port.rotate(ws, pane.id, request.reverse);
				return done(`${pane.id} を含む分割を回しました。`, pane.id);
			}
			case "resize": {
				const pane = await one(request.pane);
				await this.rights.permit(
					caller,
					workspace,
					pane,
					"ペーンの大きさを変える",
				);
				await port.resize(ws, pane.id, {
					...(request.width === undefined
						? {}
						: { width: sized(request.width, pane.width) }),
					...(request.height === undefined
						? {}
						: { height: sized(request.height, pane.height) }),
				});
				return done(`${pane.id} の大きさを変えました。`, pane.id);
			}
			case "equalize": {
				const panes = await panesOf();
				await this.rights.permitTab(
					caller,
					workspace,
					panes.filter((p) => p.tabActive),
					"タブのペーンを等分する",
				);
				await port.equalize(ws);
				return done("画面のタブのペーンを等しくしました。");
			}
			case "fix": {
				const pane = await one(request.pane);
				await this.rights.permit(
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
				await this.rights.permitTab(
					caller,
					workspace,
					inTab,
					"タブのターミナルへの同時入力を切り替える",
				);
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
				await this.rights.permit(
					caller,
					workspace,
					pane,
					"ペーンに映すものを替える",
				);
				await port.retarget(ws, pane.id, request.to);
				return done(
					`${pane.id} に${pageKindWords(pane.of)} ${request.to} を映しました。`,
					pane.id,
				);
			}
			case "detach": {
				const pane = await one(request.pane);
				await this.rights.permit(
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
				await this.rights.permit(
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
					throw new Refusal(
						`${pane.id} のタブは 1 つだけで、ほかに閉じるものがありません。`,
					);
				for (const one of closing)
					await this.rights.permit(
						caller,
						workspace,
						one,
						this.rights.closing(one),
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
				if (caller.actor.kind === "agent")
					throw new Refusal("ペーンを共有できるのはマスターだけです。");
				refuseUnproven(PANE_GIVES.share, caller);
				if (this.ports.agentName(request.with) === undefined)
					throw new Refusal(
						`エージェント ${request.with} はいません (devhub --tell agent list で一覧できます)。`,
					);
				const pane = await one(request.pane);
				this.ports.owners.grant(ws, pane.id, `agent:${request.with}`);
				return done(
					`${this.rights.ownerText(`agent:${request.with}`)} が ${pane.id} でものを動かしたり止めたりできるようにしました。`,
					pane.id,
				);
			}
			case "access": {
				const pane = await one(request.pane);
				if (pane.program === undefined)
					throw new Refusal(
						`${pane.id} は ${pageKindWords(pane.of)} で、ターミナルではありません。エージェントへの許可 (pane access) はターミナルのペーンにあります。`,
					);
				const changes = request.settings || request.set.length > 0;
				if (changes && caller.actor.kind === "agent") {
					const wanted = request.set
						.filter((one) => one.on)
						.map((one) => `「${grantLabel(one.grant)}」`)
						.join("と");
					throw new Refusal(
						`ターミナルの許可を変えられるのはマスターだけです (何も変えていません)。${
							wanted === ""
								? "変えたいことは、マスターに会話で頼んでください。"
								: `必要な許可は、マスターに一度こう頼んでください: 「ターミナル${paneName(pane)}でエージェントに${wanted}を許可してください: そのターミナルを選び、ステータスバー右のターミナルの項目でチェックを付けます。」`
						}いまの許可は pane access ${pane.id} (フラグなし) か pane list で見えます。`,
					);
				}
				// Back to the settings may give one that was taken here.
				if (request.settings || request.set.some((one) => one.on))
					refuseUnproven(PANE_GIVES.access, caller);
				if (request.settings) this.ports.terminalAccess.reset(pane.id);
				for (const one of request.set)
					this.ports.terminalAccess.set(pane.id, one.grant, one.on);
				const held = this.ports.terminalAccess.held(pane.id);
				return {
					message: `${pane.id} (${paneName(pane)}) がエージェントに許可していること: ${terminalAccessLine(held.on)}。${grantsOrigin(held)}`,
					data: {
						pane: pane.id,
						agentAccess: held.on,
						agentAccessSetHere: held.here,
					},
					output: !changes,
				};
			}
		}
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
