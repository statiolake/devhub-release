/**
 * What an earlier DevHub kept in tmux sessions of its own (an Agent's session,
 * a Workspace's terminals, an Agent's side terminals), taken into the one
 * session every PTY is a window of (`devhub-pty`), its programs running on:
 * `break-pane` keeps a pane's process and its screen. A session left empty ends
 * by itself. `docs/terminal-mode.md` says until when.
 */

import type { TmuxTerminalRuntimeOptions } from "./tmux.js";
import {
	type AgentId,
	mintId,
	type PtyId,
	readId,
	type WorkspaceId,
} from "../../model/ids.js";
import { oneAtATime } from "../../model/inTurn.js";
import type { PageOf } from "../../model/page.js";
import { newPage } from "../../model/workspacePages.js";
import { adoptedText } from "../pty/tmux/tmuxPtyServer.js";
import {
	PTY_OPTION,
	PTY_SESSION,
	PTY_SESSION_TARGET,
	currentWindowTarget,
	sessionTarget,
} from "../pty/tmux/names.js";
import type { Runtime } from "../runtime/runtime.js";
import { FIELD_SEPARATOR, parseCapture } from "./command.js";
import type { ReportAnomaly } from "./ports.js";
import {
	ptyWindowTarget,
	ptyWindowMarks,
	type OlderMark,
	setWindowOption,
	ptySessionSetup,
	PTY_SHELL_OPTION,
	LOGIN_SHELL,
	PTY_FROM_OPTION,
} from "./ptyWindows.js";
import type { TmuxServer, ServerCalls } from "./tmuxServer.js";
import type { ServerLook } from "./serverLook.js";
import {
	type SessionInfo,
	isMarked,
	AGENT_CONTEXT,
	WORKSPACE_CONTEXT,
	TERMINAL_CONTEXT,
	AGENT_ID_OPTION,
	hasPtySession,
} from "./tmuxSessions.js";
import { machinePrefix, machineWhere } from "../../model/machineName.js";
import { Refusal } from "../../model/refusal.js";
import type { NewPane } from "../../model/layoutShape.js";
import { readTmuxLayout } from "../../model/tmuxWindowLayout.js";
import { isOurs } from "./owner.js";

/** As a notice names it. */
const TAKING_IN = "以前の DevHub のセッションの引き継ぎ";

/** Each pane as the values of `fields`. */
async function panesOf(
	at: ServerCalls,
	session: SessionInfo,
	fields: readonly string[],
): Promise<string[][]> {
	const listed = await at.must([
		"list-panes",
		"-s",
		"-t",
		// `-s` or not, it takes a window: a session's name alone is, first, the
		// window of that name in whatever session tmux looks at.
		currentWindowTarget(session.name),
		"-F",
		fields.join(FIELD_SEPARATOR),
	]);
	return parseCapture(listed.stdout)
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => line.split(FIELD_SEPARATOR));
}

/** It becomes a window of `devhub-pty`. */
function breakOut(pane: string, id: PtyId): string[] {
	return [
		"break-pane",
		"-d",
		...["-s", pane],
		...["-t", PTY_SESSION_TARGET],
		...["-n", id],
	];
}

/** `session` becomes `devhub-pty`. */
function asPtySession(session: SessionInfo): string[] {
	return ["rename-session", "-t", sessionTarget(session.name), PTY_SESSION];
}

export class OlderSessions {
	private readonly oneAtATime = oneAtATime();
	/**
	 * The sessions said to be left where they are. Every listing looks at them
	 * again, so that one is taken in once it can be; it is said once.
	 */
	private readonly leftSaid = new Set<string>();

	constructor(
		private readonly o: {
			readonly server: TmuxServer;
			readonly host: Runtime;
			/** What is taken in is marked with it. */
			readonly owner: string;
			readonly home: string;
			readonly named: TmuxTerminalRuntimeOptions["named"];
			readonly reportAnomaly: ReportAnomaly;
		},
	) {}

	/**
	 * True when a session has moved, or a PTY been marked again, since `seen` was read, and the caller's
	 * listing is to be read again. One taking-in at a time, on a listing read
	 * inside it: of two listings at once that see the same session, the second
	 * would move what the first has moved.
	 */
	async takeIn(
		at: ServerCalls,
		seen: Pick<ServerLook, "sessions" | "older">,
	): Promise<boolean> {
		if (this.toTakeIn(seen) === undefined) return false;
		return this.oneAtATime(async () => {
			const fresh = await this.o.server.look(at);
			const taking = this.toTakeIn(fresh);
			// The taking-in before this one moved them.
			if (taking === undefined) return true;
			for (const one of taking.marks) await this.markAgain(at, one);
			if (taking.terminals.length > 0)
				await this.adoptTerminals(at, taking.terminals);
			const agents = await this.adoptAgents(at, taking.agents);
			return taking.marks.length > 0 || taking.terminals.length > 0 || agents;
		});
	}

	/**
	 * This DevHub's are what it made, and what a build from before owners made in
	 * one of its Workspaces (ids its state minted). An Agent's session is that
	 * Agent again when the state names the Agent (or it is this DevHub's own); one
	 * from before owners whose Agent the state no longer names (a build that read
	 * it as ended dropped the row) runs on as a terminal of its Workspace, never
	 * closed for being unnamed.
	 *
	 * Undefined when there are none.
	 */
	private toTakeIn({
		sessions,
		older,
	}: Pick<ServerLook, "sessions" | "older">):
		| {
				readonly marks: readonly OlderMark[];
				readonly agents: readonly SessionInfo[];
				readonly terminals: readonly SessionInfo[];
		  }
		| undefined {
		const named = this.o.named();
		const isNamed = (id: WorkspaceId | undefined) =>
			id !== undefined && named.workspaceIds.has(id);
		const ofNamedWorkspace = ({ workspaceMark }: SessionInfo) =>
			isNamed(readId<WorkspaceId>(workspaceMark));
		const ofNamedAgent = ({ agentMark }: SessionInfo) => {
			const id = readId<AgentId>(agentMark);
			return id !== undefined && named.agentIds.has(id);
		};
		const ours = sessions.filter(
			(session) =>
				isMarked(session, this.o.home) &&
				isOurs(session.owner, this.o.owner, ofNamedWorkspace(session)),
		);
		const agents = ours.filter(
			(session) =>
				session.context === AGENT_CONTEXT &&
				isOurs(session.owner, this.o.owner, ofNamedAgent(session)),
		);
		const terminals = ours.filter(
			(session) =>
				session.workspaceMark !== undefined &&
				(session.context === WORKSPACE_CONTEXT ||
					session.context === TERMINAL_CONTEXT ||
					(session.context === AGENT_CONTEXT && !agents.includes(session))),
		);
		const marks = older.filter((one) =>
			isOurs(one.devhub, this.o.owner, isNamed(one.workspaceId)),
		);
		return agents.length === 0 && terminals.length === 0 && marks.length === 0
			? undefined
			: { marks, agents, terminals };
	}

	/** Its program runs on, under an id of today's form. */
	private async markAgain(at: ServerCalls, { pane }: OlderMark): Promise<void> {
		const id = mintId<PtyId>();
		await at.must([
			...["rename-window", "-t", pane, id, ";"],
			...setWindowOption(pane, PTY_OPTION, id),
		]);
	}

	/** Each Agent's pane, marked as its PTY. True when one moved. */
	private async adoptAgents(
		at: ServerCalls,
		sessions: readonly SessionInfo[],
	): Promise<boolean> {
		let any = false;
		for (const session of sessions) {
			const agentId = readId<AgentId>(session.agentMark);
			if (session.context !== AGENT_CONTEXT || agentId === undefined) continue;
			const rows = await panesOf(at, session, [
				"#{pane_id}",
				`#{${AGENT_ID_OPTION}}`,
			]);
			// Anything but one pane, its session's Agent's, is not an Agent's session as
			// DevHub made it, and is left as it is.
			if (rows.length !== 1 || rows[0]?.[1] !== agentId) {
				if (this.leftSaid.has(session.name)) continue;
				this.leftSaid.add(session.name);
				this.o.reportAnomaly(
					new Refusal(
						`${session.name}${machineWhere(this.o.host.names)} has ${String(rows.length)} panes, not the one of its Agent, so it was left where it is`,
						`${machinePrefix(this.o.host.names)}tmux のセッション ${session.name} は、エージェントのペーン 1 つだけではなくなっているため、動いたまま残しました。余分なペーンを閉じると引き継ぎます。`,
					),
					TAKING_IN,
				);
				continue;
			}
			const pane = rows[0][0] ?? "";
			const there = await this.ptySessionThere(at);
			const id = mintId<PtyId>();
			const target = ptyWindowTarget(id);
			const marks = ptyWindowMarks(target, {
				id,
				// One from before that was marked included.
				devhub: this.o.owner,
				workspaceId: readId<WorkspaceId>(session.workspaceMark),
				owner: { kind: "agent", agentId },
			});
			await at.must(
				there
					? [...breakOut(pane, id), ...marks]
					: // No `devhub-pty` yet: the session becomes it, so no
						// window is ever made to start one.
						[
							...asPtySession(session),
							";",
							"rename-window",
							"-t",
							PTY_SESSION_TARGET,
							id,
							...ptySessionSetup(this.o.home),
							...marks,
						],
			);
			any = true;
		}
		return any;
	}

	/**
	 * Each pane of a `ws-` session, or of an Agent's side terminal (a `tm-`
	 * session, which comes as tabs of its Workspace's), becomes a terminal PTY of
	 * the Workspace. Where
	 * it was goes with it (`PTY_FROM_OPTION`), its tab's tree read from tmux's
	 * `#{window_layout}`. A window whose layout does not read is said, and its
	 * panes come as tabs.
	 */
	private async adoptTerminals(
		at: ServerCalls,
		sessions: readonly SessionInfo[],
	): Promise<void> {
		for (const session of sessions) {
			const rows = await panesOf(at, session, [
				"#{window_index}",
				"#{window_active}",
				"#{window_zoomed_flag}",
				"#{window_layout}",
				"#{pane_id}",
				"#{pane_active}",
			]);
			const pageOfPane = new Map(
				rows.map((row): [string, PageOf<"terminal">] => [
					row[4] ?? "",
					newPage({ kind: "terminal", ptyId: mintId() }),
				]),
			);
			const windows = [...new Set(rows.map((row) => row[0] ?? ""))];
			const from = new Map<string, string>();
			for (const [order, index] of windows.entries()) {
				const panes = rows.filter((row) => row[0] === index);
				const first = panes[0];
				if (first === undefined) continue;
				const laid = new Map(
					panes.map((row): [string, NewPane] => {
						const pane = row[4] ?? "";
						return [pane, { id: mintId(), pageId: pageOfPane.get(pane)!.id }];
					}),
				);
				const root = readTmuxLayout(first[3] ?? "", (n) =>
					laid.get(`%${String(n)}`),
				);
				if (root === undefined) {
					this.o.reportAnomaly(
						new Refusal(
							`the layout of window ${index} of ${session.name}${machineWhere(this.o.host.names)} did not read, so its panes come back as tabs of their own: ${first[3] ?? ""}`,
							`${machinePrefix(this.o.host.names)}tmux のセッション ${session.name} の分割を読み取れなかったため、中のターミナルをそれぞれ別のタブで開きます。`,
						),
						"以前の DevHub のターミナルの配置の復元",
					);
					continue;
				}
				const focusedId = laid.get(
					(panes.find((row) => row[5] === "1") ?? first)[4] ?? "",
				)?.id;
				if (focusedId === undefined) continue;
				const text = adoptedText({
					group: session.name,
					order,
					active: first[1] === "1",
					tab: {
						id: mintId(),
						root,
						focusedId,
						...(first[2] === "1" ? { zoomedId: focusedId } : {}),
					},
					pages: panes.map((row) => pageOfPane.get(row[4] ?? "")!),
				});
				for (const row of panes) from.set(row[4] ?? "", text);
			}
			for (const row of rows) {
				const pane = row[4] ?? "";
				const id = pageOfPane.get(pane)!.content.ptyId;
				const there = await this.ptySessionThere(at);
				const target = ptyWindowTarget(id);
				const hint = from.get(pane);
				await at.must([
					...(there
						? []
						: // No `devhub-pty` yet: the session becomes it, and
							// its panes are broken out inside it.
							[...asPtySession(session), ...ptySessionSetup(this.o.home), ";"]),
					...breakOut(pane, id),
					...ptyWindowMarks(target, {
						id,
						devhub: this.o.owner,
						workspaceId: readId<WorkspaceId>(session.workspaceMark),
						owner: { kind: "terminal" },
					}),
					// A Workspace's pane from before step 3 was its login shell.
					";",
					...setWindowOption(target, PTY_SHELL_OPTION, LOGIN_SHELL),
					...(hint === undefined
						? []
						: [";", ...setWindowOption(target, PTY_FROM_OPTION, hint)]),
				]);
			}
		}
	}

	private async ptySessionThere(at: ServerCalls): Promise<boolean> {
		const { sessions } = await this.o.server.look(at);
		return hasPtySession(sessions);
	}
}
