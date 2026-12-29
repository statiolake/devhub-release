/**
 * What an earlier DevHub kept in tmux sessions of its own — an Agent's
 * session, a Workspace's terminals, an Agent's side terminals — taken into
 * the one session every PTY is a window of (`devhub-pty`), its programs
 * running on. `docs/decisions/layout.md` says until when.
 */

import type { TmuxTerminalRuntimeOptions } from "./tmux.js";
import { isPtyId, type PtyId, ptyIdWritten } from "../../model/ptyId.js";
import { oneAtATime } from "../../model/inTurn.js";
import { workspaceIdWritten } from "../../model/ids.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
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
	setWindowOption,
	ptySessionSetup,
	PTY_SHELL_OPTION,
	LOGIN_SHELL,
	PTY_FROM_OPTION,
} from "./ptyWindows.js";
import type { TmuxServer, ServerCalls } from "./tmuxServer.js";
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
import { isPageId, mintPageId, type PageId } from "../../model/pageId.js";
import { readTmuxLayout } from "../../model/tmuxWindowLayout.js";
import { isOurs } from "./owner.js";

/** The taking-in, as a notice names it (`errorWire`). */
const TAKING_IN = "以前の DevHub のセッションの引き継ぎ";

/** Every pane of a session, each as the values of `fields`. */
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

/** Make `pane` a window of `devhub-pty` named `id`. */
function breakOut(pane: string, id: PtyId): string[] {
	return [
		"break-pane",
		"-d",
		...["-s", pane],
		...["-t", PTY_SESSION_TARGET],
		...["-n", id],
	];
}

/** Make `session` the one every PTY is a window of. */
function asPtySession(session: SessionInfo): string[] {
	return ["rename-session", "-t", sessionTarget(session.name), PTY_SESSION];
}

export class OlderSessions {
	/** The taking-in under way, which the next one waits for (`takeIn`). */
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
			/** This DevHub's owner id, which what is taken in is marked with. */
			readonly owner: string;
			/** This person's home there: a session DevHub made names it. */
			readonly home: string;
			readonly named: TmuxTerminalRuntimeOptions["named"];
			readonly reportAnomaly: ReportAnomaly;
		},
	) {}

	/**
	 * Take in what of `sessions` is this DevHub's and not yet in
	 * `devhub-pty`: true when a session has moved since `sessions` was read,
	 * and the caller's listing is to be read again. One taking-in at a time, on a listing read inside it: of
	 * two listings at once that see the same session, the second would move
	 * what the first has moved.
	 */
	async takeIn(
		at: ServerCalls,
		sessions: readonly SessionInfo[],
	): Promise<boolean> {
		if (this.toTakeIn(sessions) === undefined) return false;
		return this.oneAtATime(async () => {
			const fresh = await this.o.server.look(at);
			const taking = this.toTakeIn(fresh.sessions);
			// The taking-in before this one moved them.
			if (taking === undefined) return true;
			if (taking.terminals.length > 0)
				await this.adoptTerminals(at, taking.terminals);
			const agents = await this.adoptAgents(at, taking.agents);
			return taking.terminals.length > 0 || agents;
		});
	}

	/**
	 * The sessions of `sessions` this DevHub takes into `devhub-pty`, by kind;
	 * undefined when there are none. This DevHub's are what it made, and
	 * what a build from before owners made in one of its Workspaces (ids its
	 * state minted). An Agent's session is that Agent again when the state
	 * names the Agent (or it is this DevHub's own); one from before owners
	 * whose Agent the state no longer names — a build that read it as ended
	 * dropped the row — runs on as a terminal of its Workspace, never closed
	 * for being unnamed.
	 */
	private toTakeIn(sessions: readonly SessionInfo[]):
		| {
				readonly agents: readonly SessionInfo[];
				readonly terminals: readonly SessionInfo[];
		  }
		| undefined {
		const named = this.o.named();
		const ofNamedWorkspace = ({ workspaceMark }: SessionInfo) => {
			const id = workspaceIdWritten(workspaceMark);
			return id !== undefined && named.workspaces.has(id);
		};
		const ofNamedPty = ({ agentMark }: SessionInfo) => {
			const id = ptyIdWritten(agentMark);
			return id !== undefined && named.agents.has(id);
		};
		const ours = sessions.filter(
			(session) =>
				isMarked(session, this.o.home) &&
				isOurs(session.owner, this.o.owner, ofNamedWorkspace(session)),
		);
		const agents = ours.filter(
			(session) =>
				session.context === AGENT_CONTEXT &&
				isOurs(session.owner, this.o.owner, ofNamedPty(session)),
		);
		const terminals = ours.filter(
			(session) =>
				session.workspaceMark !== undefined &&
				(session.context === WORKSPACE_CONTEXT ||
					session.context === TERMINAL_CONTEXT ||
					(session.context === AGENT_CONTEXT && !agents.includes(session))),
		);
		return agents.length === 0 && terminals.length === 0
			? undefined
			: { agents, terminals };
	}

	/**
	 * Move Agents' sessions from before `devhub-pty` into it: each one's
	 * pane becomes a window of its own, its process and its screen as they
	 * were (`break-pane` keeps both), marked as a PTY of the same id and the
	 * owner, this DevHub's; the session, empty, ends by itself. Only sessions
	 * whose marker tuple is an Agent's; `toTakeIn` says whose. True when one
	 * moved.
	 */
	private async adoptAgents(
		at: ServerCalls,
		sessions: readonly SessionInfo[],
	): Promise<boolean> {
		let any = false;
		for (const session of sessions) {
			if (session.context !== AGENT_CONTEXT || session.agentMark === undefined)
				continue;
			if (!isPtyId(session.agentMark)) continue;
			const id = session.agentMark;
			const rows = await panesOf(at, session, [
				"#{pane_id}",
				`#{${AGENT_ID_OPTION}}`,
			]);
			// One pane, its session's Agent's: anything else is not an
			// Agent's session as DevHub made it, and is left as it is.
			if (rows.length !== 1 || rows[0]?.[1] !== id) {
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
			const target = ptyWindowTarget(id);
			const marks = ptyWindowMarks(target, {
				id,
				// Taken in as this DevHub's, one from before owners included.
				owner: this.o.owner,
				workspaceId: workspaceIdWritten(session.workspaceMark),
				kind: "agent",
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
	 * Move Workspace terminals from before step 3 into `devhub-pty`: each
	 * pane of a `ws-` session (or of an Agent's side terminal, a `tm-`
	 * session, which comes as tabs of its Workspace's) becomes a window of
	 * its own, its process and
	 * its screen as they were (`break-pane`), a terminal PTY of the
	 * Workspace with the id it was given (`@devhub-pty`, from `pane`/`term`)
	 * or a new one, and with where it was (`PTY_FROM_OPTION`): its tab, in
	 * order, and the tab's tree read from tmux's `#{window_layout}`
	 * (`model/tmuxWindowLayout.ts`), which the layout takes back
	 * (`main/pane/treeLayout.ts`). The session, empty, ends by itself. A
	 * window whose layout does not read is said, and its panes come as tabs.
	 */
	private async adoptTerminals(
		at: ServerCalls,
		sessions: readonly SessionInfo[],
	): Promise<void> {
		const taken = new Set(
			(await this.o.server.look(at)).windows.map((one) => one.id),
		);
		for (const session of sessions) {
			const rows = await panesOf(at, session, [
				"#{window_index}",
				"#{window_active}",
				"#{window_zoomed_flag}",
				"#{window_layout}",
				"#{pane_id}",
				"#{pane_active}",
				`#{${PTY_OPTION}}`,
			]);
			const ids = new Map<string, PageId>();
			for (const row of rows) {
				const pane = row[4] ?? "";
				const marked = row[6] ?? "";
				const id =
					isPageId(marked) && !taken.has(marked) ? marked : mintPageId();
				taken.add(id);
				ids.set(pane, id);
			}
			const windows = [...new Set(rows.map((row) => row[0] ?? ""))];
			const from = new Map<string, string>();
			for (const [order, index] of windows.entries()) {
				const panes = rows.filter((row) => row[0] === index);
				const first = panes[0];
				if (first === undefined) continue;
				const root = readTmuxLayout(first[3] ?? "", (n) =>
					ids.get(`%${String(n)}`),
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
				const focused = ids.get(
					(panes.find((row) => row[5] === "1") ?? first)[4] ?? "",
				);
				if (focused === undefined) continue;
				const tab: AdoptedTab = {
					group: session.name,
					order,
					active: first[1] === "1",
					focused,
					...(first[2] === "1" ? { zoomed: focused } : {}),
					root,
				};
				for (const row of panes) from.set(row[4] ?? "", JSON.stringify(tab));
			}
			for (const row of rows) {
				const pane = row[4] ?? "";
				const id = ids.get(pane);
				if (id === undefined) continue;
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
						owner: this.o.owner,
						workspaceId: workspaceIdWritten(session.workspaceMark),
						kind: "terminal",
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
