/**
 * What `term` does in a terminal: types, presses keys, pastes, reads its
 * screen, waits for it, runs a command in a tab of its own, sends a signal.
 */

import { isOneOf } from "../../model/oneOf.js";
import type { PageId } from "../../model/pageId.js";
import type { WorkspaceId } from "../../model/ids.js";
import { hasControlCharacter } from "../../model/controlCharacters.js";
import { sleep, SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import {
	isEditKey,
	type PaneRequest,
	type PaneSelector,
	type TextRange,
} from "../../model/paneCommands.js";
import { keyCap } from "../../model/keyNotation.js";
import { Refusal } from "../../model/refusal.js";
import {
	isEntryMark,
	keyParts,
	parseKeys,
	type Key,
} from "../../model/vimKeys.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import type { PtyInput } from "../pty/ptyServer.js";
import type { NewPanes } from "./newPanes.js";
import type { PaneOwners } from "./owners.js";
import {
	done,
	type PaneAnswer,
	type PaneCaller,
	personHand,
} from "./paneCall.js";
import type { PaneAct, PaneRights } from "./paneRights.js";
import { endData, endText, paneProgram, visible } from "./paneWords.js";
import type { PanesNow } from "./panesNow.js";
import type { NewTerminal, Pane, PaneLayout, PaneProgram } from "./ports.js";
import type { PaneServicePorts } from "./paneService.js";

const POLL_MS = 250;

/** The commands that act in a terminal; each reads the pages first. */
const TERMINAL_COMMANDS = [
	"type",
	"keys",
	"paste",
	"capture",
	"signal",
	"wait",
	"run",
] as const;
export type TerminalRequest = Extract<
	PaneRequest,
	{ kind: (typeof TERMINAL_COMMANDS)[number] }
>;

export function isTerminalRequest(
	request: PaneRequest,
): request is TerminalRequest {
	return isOneOf(TERMINAL_COMMANDS, request.kind);
}

export interface TerminalCommandsPorts {
	readonly layout: Pick<PaneLayout, "list" | "close">;
	readonly ptys: PaneServicePorts["ptys"];
	readonly owners: Pick<PaneOwners, "forget">;
	readonly rights: PaneRights;
	readonly panes: PanesNow;
	readonly newPanes: Pick<NewPanes, "run">;
	readonly clock?: Clock;
}

export class TerminalCommands {
	readonly #ports: TerminalCommandsPorts;
	readonly #clock: Clock;

	constructor(ports: TerminalCommandsPorts) {
		this.#ports = ports;
		this.#clock = ports.clock ?? SYSTEM_CLOCK;
	}

	async perform(
		request: TerminalRequest,
		workspace: NamedWorkspace,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const ws = workspace.id;
		const one = async (selector: PaneSelector) =>
			this.#ports.panes.find(
				selector,
				await this.#ports.panes.panesOf(workspace),
				caller,
				workspace,
			);
		switch (request.kind) {
			case "type": {
				const pane = this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`制御文字を含む文字を打つ: ${visible(request.text)}`,
					hasControlCharacter(request.text) ? "run" : "text",
				);
				await this.send(workspace, pane, caller, {
					kind: "text",
					text: request.text,
				});
				return done(`${pane.id} に入力しました。`, pane.id);
			}
			case "keys": {
				const pane = this.live(await one(request.pane));
				const keys = parsedKeys(request.keys);
				if (keys.length === 0)
					throw new Refusal("keys にはキーを 1 つ以上付けてください。");
				const risky = keys.filter((key) => !harmless(key));
				await this.permit(
					caller,
					workspace,
					pane,
					`キーを押す: ${keys.join(" ")}`,
					risky.length > 0 ? "run" : "text",
				);
				await this.send(workspace, pane, caller, { kind: "keys", keys });
				return done(
					`${pane.id} でキーを ${String(keys.length)} 個押しました。`,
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
					hasControlCharacter(request.text.replace(/\t/gu, ""))
						? "run"
						: "text",
				);
				await this.send(workspace, pane, caller, {
					kind: "paste",
					text: request.text,
				});
				return done(`${pane.id} に貼り付けました。`, pane.id);
			}
			case "capture": {
				const pane = await one(request.pane);
				paneProgram(pane);
				this.#ports.rights.refuseUngranted(caller, pane, "read");
				const text = await this.capture(
					ws,
					pane.id,
					request.range,
					request.ansi,
				);
				return { message: text, data: { pane: pane.id, text }, output: true };
			}
			case "signal": {
				const pane = this.live(await one(request.pane));
				await this.permit(
					caller,
					workspace,
					pane,
					`シグナル ${request.signal} を送る (${pane.program.command} へ)`,
				);
				await (await this.#ports.ptys(ws)).signal(pane.id, request.signal);
				return done(
					`${pane.id} の前面で動くものに ${request.signal} を送りました。`,
					pane.id,
				);
			}
			case "wait":
				return this.wait(workspace, request, caller);
			case "run":
				return this.runCommand(workspace, request, caller);
		}
	}

	/**
	 * `PaneRights.permit` for what reaches the program in front of a
	 * terminal: where the person was asked, it is still the one they were
	 * asked about, and the caller still has the grant.
	 */
	private async permit(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: Pane,
		what: string,
		act: PaneAct = "arrange",
	): Promise<void> {
		const { rights, panes } = this.#ports;
		if (!(await rights.permit(caller, workspace, pane, what, act))) return;
		this.live(await panes.asAsked(workspace, pane));
		rights.refuseUngranted(caller, pane, act);
	}

	/** Input for a terminal: the one road `term`'s takes to its PTY. */
	private async send(
		workspace: NamedWorkspace,
		pane: Pane,
		caller: PaneCaller,
		input: PtyInput,
	): Promise<void> {
		const ptys = await this.#ports.ptys(workspace.id);
		if (!personHand(caller)) this.#ports.rights.markUsed(workspace.id, pane.id);
		await ptys.input(pane.id, input);
	}

	/**
	 * What `term capture` shows of a pane: its PTY's text, each line's
	 * trailing blanks and the blank lines at the end left off, and only the
	 * last `lines` asked for.
	 */
	private async capture(
		workspaceId: WorkspaceId,
		id: PageId,
		range: TextRange,
		ansi: boolean,
	): Promise<string> {
		const { screen } = await (
			await this.#ports.ptys(workspaceId)
		).text(id, range, ansi);
		const lines = screen
			.replace(/\n$/u, "")
			.split("\n")
			.map((line) => line.trimEnd());
		while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
		const kept = typeof range === "object" ? lines.slice(-range.lines) : lines;
		return kept.join("\n");
	}

	/** A pane whose program runs: what `term` types into and signals. */
	private live(pane: Pane): Pane & { readonly program: PaneProgram } {
		const program = paneProgram(pane);
		if (program.ended !== undefined)
			throw new Refusal(
				`${pane.id} のプログラムは終わっていて (${endText(program.ended)})、送っても読むものがありません。`,
			);
		return { ...pane, program };
	}

	private async wait(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "wait" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.#ports.layout;
		const first = this.#ports.panes.find(
			request.pane,
			await this.#ports.panes.panesOf(workspace),
			caller,
			workspace,
		);
		paneProgram(first);
		const until = this.#clock.now() + request.timeoutSeconds * 1000;
		const pattern =
			request.until.kind === "text"
				? new RegExp(request.until.pattern, "mu")
				: undefined;
		let last: string | undefined;
		let quietSince = this.#clock.now();
		for (;;) {
			if (caller.asker?.gone.aborted === true)
				throw new Refusal("頼んだコマンドがなくなりました。");
			// Each look, so 画面を読む taken away while it waits ends the wait.
			this.#ports.rights.refuseUngranted(caller, first, "read");
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === first.id,
			);
			if (request.until.kind === "exit") {
				const program = pane === undefined ? undefined : paneProgram(pane);
				if (program === undefined || program.ended !== undefined)
					return {
						message: `${first.id} は終わりました${program?.ended === undefined ? " (閉じました)" : ` (${endText(program.ended)})`}。`,
						data: {
							pane: first.id,
							ended: true,
							...endData(program?.ended),
						},
						output: true,
					};
			} else {
				if (pane === undefined)
					throw new Refusal(`${first.id} は待っている間に閉じました。`);
				const text = await this.capture(workspace.id, pane.id, "screen", false);
				if (pattern !== undefined) {
					const found = pattern.exec(text);
					if (found !== null)
						return {
							message: `${first.id} に ${JSON.stringify(found[0])} が出ました。`,
							data: { pane: first.id, match: found[0] },
							output: true,
						};
				} else if (request.until.kind === "idle") {
					if (text !== last) {
						last = text;
						quietSince = this.#clock.now();
					} else if (
						this.#clock.now() - quietSince >=
						request.until.seconds * 1000
					)
						return {
							message: `${first.id} は ${String(request.until.seconds)} 秒静かです。`,
							data: { pane: first.id, idle: true },
							output: true,
						};
				}
			}
			if (this.#clock.now() >= until)
				throw new Refusal(
					`${String(request.timeoutSeconds)} 秒待ちましたが、${first.id} は${
						request.until.kind === "exit"
							? "まだ動いています"
							: request.until.kind === "text"
								? `まだ /${request.until.pattern}/ を表示していません`
								: "まだ静かになっていません"
					} (--timeout で長くできます)。`,
				);
			await sleep(this.#clock, POLL_MS);
		}
	}

	private async runCommand(
		workspace: NamedWorkspace,
		request: Extract<PaneRequest, { kind: "run" }>,
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const port = this.#ports.layout;
		await this.#ports.panes.panesOf(workspace);
		const terminal: NewTerminal = {
			command: request.command,
			...(request.cwd === undefined ? {} : { cwd: request.cwd }),
			// Kept until read: its last screen and exit status are the answer.
			keep: true,
		};
		const id = await this.#ports.newPanes.run(workspace, terminal, caller);
		if (request.detach)
			return {
				message: `${id}: ${request.command.join(" ")} を自分のタブで動かしています (${goOnWith(id)})。`,
				data: { pane: id, detached: true },
				output: true,
			};
		const until = this.#clock.now() + request.timeoutSeconds * 1000;
		for (;;) {
			const pane = (await port.list(workspace.id))?.find(
				(one) => one.id === id,
			);
			if (pane === undefined)
				throw new Refusal(
					`${id} はコマンドが終わる前に閉じたので、出力はもうありません。`,
				);
			const program = paneProgram(pane);
			if (program.ended !== undefined) {
				const output = (
					await this.capture(workspace.id, pane.id, "all", false)
				).trimEnd();
				if (!request.keep) {
					// Its command ended: nothing of it is lost.
					await port.close(workspace.id, [id], false);
					this.#ports.owners.forget(id);
				}
				return {
					message: `${output}\n[${endText(program.ended)}${request.keep ? `。${id} として残しました` : ""}]`,
					data: {
						pane: request.keep ? id : null,
						output,
						...endData(program.ended),
					},
					output: true,
				};
			}
			if (caller.asker?.gone.aborted === true || this.#clock.now() >= until)
				throw new Refusal(
					`${request.command.join(" ")} は ${String(request.timeoutSeconds)} 秒たっても ${id} で動いています (${goOnWith(id)})。`,
				);
			await sleep(this.#clock, POLL_MS);
		}
	}
}

/** What a caller does next with terminal `id`, whose command runs on. */
const goOnWith = (id: PageId): string =>
	`term wait ${id} --exit、term capture ${id}、pane close ${id}`;

/** Whether pressing it runs or stops nothing: a character, or a key that only edits or moves. */
function harmless(key: Key): boolean {
	const { modifiers, name, char } = keyParts(key);
	if (modifiers.has("C") || modifiers.has("M")) return false;
	return char === undefined
		? name !== undefined && isEditKey(name)
		: !hasControlCharacter(char);
}

/** Vim's notation, read into keys; throws, saying which, on one that is none. */
export function parsedKeys(words: readonly string[]): readonly Key[] {
	// A key's name without its brackets is letters here, and pressing them one
	// by one looks done: said instead.
	for (const word of words)
		if (
			[...word].length > 1 &&
			!word.includes("<") &&
			keyCap(word) !== undefined
		)
			throw new Refusal(
				`${word} はキーの名前ですが、このままでは ${String([...word].length)} 文字として打たれます。キーは <CR> (Return)、<C-c>、<Esc>、<Tab>、<Up>、<F5> のように < > で囲んで書いてください。その文字を打つなら term type を使ってください。`,
			);
	const keys = words.flatMap(parseKeys);
	for (const key of keys) {
		if (keyParts(key).modifiers.has("D"))
			throw new Refusal(
				`${key}: ターミナルに Cmd キーはありません (C- は Control、M- は Alt)`,
			);
		if (isEntryMark(key))
			throw new Refusal(`${key} は押せるキーではありません`);
	}
	return keys;
}

export function withStdin<R extends PaneRequest>(
	request: R,
	stdin: string | undefined,
): R {
	if (request.kind !== "type" && request.kind !== "paste") return request;
	if (request.stdin !== true) return request;
	if (stdin === undefined)
		throw new Refusal(
			`- は標準入力からテキストを読みますが、何もパイプで渡されていません。- の文字を入れるなら -- の後に書いてください (term ${request.kind} <ペーン> -- -)。`,
		);
	return {
		...request,
		text: request.kind === "type" ? stdin.replace(/\n$/u, "") : stdin,
	};
}
