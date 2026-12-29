/**
 * A pane made because it was asked for (`pane split`, `pane tab new`, `term
 * run`): what it shows — what the words say, or what the person picks —,
 * whether that may run, and whose it is once it is there.
 */

import { NEW_TAB_PLACE, tabNumber } from "../../model/tabNames.js";
import type { PageId } from "../../model/pageId.js";
import { DIRECTION_WORDS } from "../../model/layoutPlaces.js";
import { posix } from "node:path";
import { allowed } from "../../model/layoutTree.js";
import { pageKindWords, pageText, kindPage } from "../../model/pageKinds.js";
import type { NewPage, PaneRequest } from "../../model/paneCommands.js";
import { Refusal } from "../../model/refusal.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import { failureReason } from "../failureReason.js";
import { ownerOf, type PaneOwners } from "./owners.js";
import { type PaneAnswer, type PaneCaller } from "./paneCall.js";
import type { AskRow, PaneQuestions } from "./paneQuestions.js";
import { consented, type PaneRights } from "./paneRights.js";
import { KIND_ENGLISH, paneName } from "./paneWords.js";
import type { PanesNow } from "./panesNow.js";
import { shellIn } from "./terminalPages.js";
import {
	type FreshWhat,
	type LaidOut,
	type NewTerminal,
	type Pane,
	type PaneContext,
	type PaneLayout,
	type PaneWhat,
	type Variant,
	variantWord,
	isFocused,
	type NewPaneOptions,
} from "./ports.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export interface NewPanesPorts {
	readonly layout: PaneLayout;
	readonly owners: Pick<PaneOwners, "setOwner">;
	readonly questions: Pick<PaneQuestions, "picked">;
	readonly rights: PaneRights;
	readonly panes: PanesNow;
}

/** The answer that a pane was made: its id and its tab, as it is typed. */
type OpenedPane = PaneAnswer & {
	readonly data: { readonly pane: PageId; readonly tab: number };
};

/** Nothing was made: what the person picked is open, and has the keyboard. */
const WENT: PaneAnswer = {
	message:
		"選んだものはもう開いているので、新しいペーンは作らず、そこへ移りました。",
	data: { pane: null },
	output: false,
};

export class NewPanes {
	readonly #ports: NewPanesPorts;

	constructor(ports: NewPanesPorts) {
		this.#ports = ports;
	}

	/** `pane split`. */
	async split(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "split" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const ws = workspace.id;
		const panes = await this.#ports.panes.shown(workspace);
		const of = this.#ports.panes.find(request.of, panes, caller, workspace);
		// Before anything is asked: a refused press shows no picker.
		if (caller.own === true)
			allowed(this.#ports.layout.current(ws), "add", [of.id]);
		const made = await this.made(
			workspace,
			request.page,
			caller,
			of,
			`${paneName(of)}の${DIRECTION_WORDS[request.direction]}`,
			false,
		);
		if (made === undefined) return WENT;
		const id = await this.#ports.layout.split(ws, of.id, request.direction, {
			...(request.size === undefined ? {} : { size: request.size }),
			focus: request.focus,
			...(request.bound === true ? { bound: true } : {}),
			...made.shown,
		});
		return this.opened(workspace, id, caller, "split", made.grant);
	}

	/** `pane tab new`. */
	async tab(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "tab-new" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const ws = workspace.id;
		// With nothing laid out (nothing yet, or its panes lost) it is the first.
		const panes =
			this.#ports.layout.known(ws) ?? (await this.#ports.layout.list(ws)) ?? [];
		const from = panes.find(isFocused);
		const made = await this.made(
			workspace,
			request.page,
			caller,
			from,
			NEW_TAB_PLACE,
			true,
		);
		if (made === undefined) return WENT;
		const id = await this.#ports.layout.newTab(ws, {
			focus: request.focus,
			...made.shown,
		});
		return this.opened(workspace, id, caller, "tab", made.grant);
	}

	/**
	 * What a pane asked for shows, once that may run (`grant`: the caller may
	 * have the pane), as the layout is told it (`shown`). Undefined: what
	 * was picked is open already, and was gone to (`Variant.goes`).
	 */
	private async made(
		workspace: NamedWorkspace,
		page: NewPage,
		caller: PaneCaller,
		from: Pane | undefined,
		where: string,
		tab: boolean,
	): Promise<
		| {
				readonly grant: boolean;
				readonly shown: Pick<NewPaneOptions, "what" | "fresh"> & {
					readonly laid: LaidOut;
				};
		  }
		| undefined
	> {
		const wanted = await this.newWhat(
			page,
			caller,
			workspace,
			from,
			where,
			tab,
		);
		if (wanted === undefined) return undefined;
		const what = startedBy(caller, wanted);
		// What the person picked (`--choose`) is theirs already.
		const asked = page.kind !== "choose" && consented(caller, what);
		const fresh = asked
			? undefined
			: this.newAgain(what, page, workspace, from?.id, tab);
		return {
			grant:
				asked &&
				(await this.#ports.rights.consentToRun(caller, workspace, what, where)),
			shown: {
				what,
				...(fresh === undefined
					? {}
					: {
							fresh: (read: readonly Pane[]) => startedBy(caller, fresh(read)),
						}),
				laid: this.recorded(workspace, caller, what),
			},
		};
	}

	/** A tab of its own for `command` (`term run`), once it may run. */
	async run(
		workspace: NamedWorkspace,
		terminal: NewTerminal,
		caller: PaneCaller,
	): Promise<PageId> {
		const what: PaneWhat = { kind: "new", of: "terminal", terminal };
		const grant = await this.#ports.rights.consentToRun(
			caller,
			workspace,
			what,
			NEW_TAB_PLACE,
		);
		const id = await this.#ports.layout.newTab(workspace.id, {
			focus: false,
			what,
			laid: this.recorded(workspace, caller, what),
		});
		const opened = await this.opened(workspace, id, caller, "tab", grant);
		return opened.data.pane;
	}

	/**
	 * What goes in a new pane the person is asked to choose (`--choose`):
	 * the one picker, a row for each thing that can be made (`variants`: a
	 * terminal, an Agent of each profile, an Editor window, a browser tab),
	 * each made at once when chosen, then the Workspace's things a pane may
	 * show again (`showable`), and once something is typed the Workspace's
	 * files, one opening in an Editor window. A row's word answers it from the CLI
	 * (`new:terminal`, `new:agent:<profile>`, `browser:<id>`). Throws when no
	 * row was picked (`picked`). Undefined: the row went to what is open
	 * already (`Variant.goes`).
	 */
	private async choose(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: PageId | undefined,
		where: string,
	): Promise<PaneWhat | undefined> {
		const what = `${where}に開くものを選ぶ`;
		const made = [...(await this.#ports.layout.kinds.variants(workspace.id))];
		const shown = await this.#ports.layout.kinds.showable(workspace.id);
		const row = (one: Variant): AskRow => ({
			word: variantWord(one),
			label: one.label ?? `新しい${pageKindWords(one.of)}`,
			english: one.english ?? `New ${KIND_ENGLISH[one.of]}`,
			of: one.look ?? one.of,
			...(one.detail === undefined ? {} : { detail: one.detail }),
			...(one.session === undefined ? {} : { session: one.session }),
			...(one.unavailable === undefined
				? {}
				: { unavailable: one.unavailable }),
		});
		const rows: readonly AskRow[] = readApart([
			...made.map(row),
			...shown.map((one) => {
				const kind = pageKindWords(one.of);
				// The one page of its kind (the group) is named by the kind.
				const only = one.label === kind;
				return {
					word: `${one.of}:${pageText(one.page)}`,
					label: only ? kind : `${kind}: ${one.label}`,
					english: only
						? KIND_ENGLISH[one.of]
						: `${KIND_ENGLISH[one.of]}: ${one.label}`,
					of: one.of,
					...(one.detail === undefined ? {} : { detail: one.detail }),
				};
			}),
		]);
		// What can be gone on with (an Agent's earlier sessions) is read from
		// the CLIs' own stores, which takes as long as they are large: the
		// question is put up without waiting for it, and its rows arrive
		// under the ones at hand. A listing that cannot be read is a row
		// that says so, never a missing source.
		const later = this.#ports.layout.kinds.resumable(workspace.id).then(
			(before): AskRow[] => {
				made.push(...before);
				return readApart(before.map(row), rows);
			},
			(error: unknown): AskRow[] => [
				{
					word: "resume:unread",
					label: "以前のセッション",
					english: "Earlier Sessions",
					unavailable: `読み込めませんでした: ${failureReason(error, "the earlier sessions were not read")}`,
				},
			],
		);
		const { word, text: file } = await this.#ports.questions.picked(caller, {
			who: this.#ports.rights.asker(caller),
			workspaceId: workspace.id,
			...(pane === undefined ? {} : { about: [pane] }),
			what,
			title: `${workspace.name}: ${what}`,
			question: `${workspace.name} の${where}に開くもの`,
			rows,
			later,
			// Its earlier sessions come in `later`: the column is declared now.
			sessionPreview: true,
			files: { workspaceId: workspace.id },
		});
		if (file !== undefined)
			return {
				kind: "new",
				of: "editor",
				editor: { file: { path: posix.join(workspace.root, file) } },
			};
		const variant = made.find(
			(one) => one.unavailable === undefined && variantWord(one) === word,
		);
		if (variant !== undefined)
			return variant.goes?.() === true ? undefined : variant.what;
		const one = shown.find(
			(each) => `${each.of}:${pageText(each.page)}` === word,
		);
		if (one !== undefined)
			return { kind: "existing", ...kindPage(one.of, one.page) };
		// A row that says why it cannot be chosen, answered from the CLI.
		const why = made.find((one) => variantWord(one) === word)?.unavailable;
		throw new Refusal(
			`${word} は選べない行なので、何も開いていません (${where})。${why ?? ""}`,
		);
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
	): Promise<PaneWhat | undefined> {
		if (page.kind === "choose")
			return this.choose(caller, workspace, from?.id, where);
		if (page.kind === "same") {
			// Nothing laid out to be like: the first terminal, as `tab new`.
			if (from === undefined)
				return {
					kind: "new",
					of: "terminal",
					terminal: shellIn({}),
				};
			return this.#ports.layout.kinds.same(workspace.id, from, tab);
		}
		if (page.kind !== "terminal") {
			if (!this.#ports.layout.kinds.makeable().includes(page.kind))
				throw new Refusal(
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
				from === undefined
					? {}
					: this.#ports.layout.kinds.context(workspace.id, from),
			),
		};
	}

	/** The terminal `page` asks for, started in `context` (`PaneContext`). */
	private terminalIn(
		page: Extract<NewPage, { readonly kind: "terminal" }>,
		context: PaneContext,
	): NewTerminal {
		return {
			// `--cwd` names a folder of the machine's: the machine's shell.
			...shellIn(page.cwd === undefined ? context : { cwd: page.cwd }),
			command: page.command,
			keep: page.keep,
		};
	}

	/**
	 * `what`, said again once the panes are read (`FreshWhat`): it was
	 * worked out from the tree as known so the pane could be laid out at
	 * once, and where the new page starts is the folder its pane of origin
	 * is in now. None for what is not worked out from that pane (what the
	 * person chose, a kind that is not made in a pane's context): it is
	 * what it was, and is made without waiting for that reading.
	 */
	private newAgain(
		what: PaneWhat,
		page: NewPage,
		workspace: NamedWorkspace,
		from: PageId | undefined,
		tab: boolean,
	): FreshWhat | undefined {
		if (from === undefined || what.kind !== "new") return undefined;
		const said = (again: (pane: Pane) => PaneWhat): FreshWhat => {
			return (read) => {
				const pane = read.find((one) => one.id === from);
				return pane === undefined ? what : again(pane);
			};
		};
		if (page.kind === "same")
			return said((pane) =>
				this.#ports.layout.kinds.same(workspace.id, pane, tab),
			);
		if (page.kind !== "terminal" || what.terminal === undefined)
			return undefined;
		return said((pane) => ({
			...what,
			terminal: this.terminalIn(
				page,
				this.#ports.layout.kinds.context(workspace.id, pane),
			),
		}));
	}

	/**
	 * Records whose a new pane is, before its program starts (`LaidOut`), and
	 * whose use it is (`PaneRights.startedWith`).
	 */
	private recorded(
		workspace: NamedWorkspace,
		caller: PaneCaller,
		what: PaneWhat,
	): LaidOut {
		const command =
			(what.kind === "new" ? what.terminal?.command : undefined) ?? [];
		return (pane) => {
			const owner = ownerOf(caller.actor);
			if (owner !== undefined)
				this.#ports.owners.setOwner(workspace.id, pane, owner);
			this.#ports.rights.startedWith(workspace.id, pane, command, caller);
		};
	}

	/** A pane just opened: touched by the caller, and said by its id. */
	private async opened(
		workspace: NamedWorkspace,
		id: PageId,
		caller: PaneCaller,
		how: "split" | "tab",
		/** The person let the caller have it (`consentToRun`). */
		grant: boolean,
	): Promise<OpenedPane> {
		const pane = (await this.#ports.panes.panesOf(workspace)).find(
			(one) => one.id === id,
		);
		if (pane === undefined)
			throw new Refusal(
				"新しいペーンは読む前に終わりました (コマンドがすぐ終了したかもしれません)。",
			);
		this.#ports.panes.touch(workspace, pane, caller);
		if (grant) this.#ports.rights.grantOpened(caller, workspace, pane.id);
		return {
			message: `${pane.id}: 新しい${how === "split" ? "ペーン" : "タブ"} (${pane.program?.command ?? pane.of})。`,
			data: { pane: pane.id, tab: tabNumber(pane.tab) },
			output: false,
		};
	}
}

/**
 * `what`, a new Agent in it recorded as `caller`'s start
 * (`PaneCaller.startRecord`), whose wait the asking command is told.
 */
function startedBy(caller: PaneCaller, what: PaneWhat): PaneWhat {
	if (what.kind !== "new" || what.of !== "agent") return what;
	const meta =
		caller.startRecord?.(
			what.agent?.resume === undefined ? "started" : "resumed",
		) ?? {};
	const held = caller.asker?.held;
	const more = {
		...(Object.keys(meta).length === 0 ? {} : { meta }),
		...(held === undefined ? {} : { held }),
	};
	return Object.keys(more).length === 0
		? what
		: { ...what, agent: { ...what.agent, ...more } };
}

/**
 * `rows` with no two that read alike, nor one that reads as one of `above`
 * does (two blank web tabs, two shells of one place): the second of them is numbered, and so on.
 */
export function readApart(
	rows: readonly AskRow[],
	above: readonly AskRow[] = [],
): AskRow[] {
	const said = new Set(above.map(asRead));
	return rows.map((row) => {
		let told = row;
		for (let n = 2; said.has(asRead(told)); n += 1)
			told = {
				...row,
				label: `${row.label}（${String(n)}）`,
				...("english" in row && row.english !== undefined
					? { english: `${row.english} (${String(n)})` }
					: {}),
			};
		said.add(asRead(told));
		return told;
	});
}

const asRead = (row: AskRow): string =>
	JSON.stringify([row.label, row.detail ?? "", row.unavailable ?? ""]);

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
	if (isAbsolutePath(requested)) return requested;
	if (here === undefined)
		throw new Refusal(
			`--cwd ${requested}: 相対パスには頼んだコマンド自身のフォルダ (${workspace.name} のマシンの) が要ります。絶対パスで渡してください。`,
		);
	return posix.join(here, requested);
}

export function withFolder<R extends PaneRequest>(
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
