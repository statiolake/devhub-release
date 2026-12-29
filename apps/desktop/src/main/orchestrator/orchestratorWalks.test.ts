import { drawn } from "../../model/random.testKit.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { requestId } from "../../model/conversation.js";
import { aQuestion } from "../../model/conversation.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { ranOut } from "../../model/row.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import {
	type EscalationId,
	taskId,
	type TaskId,
	troubleId,
	escalationId,
} from "../../model/orchestrationIds.js";
import {
	type RowKind,
	questionMarks,
	agentMarks,
} from "../../model/condition.js";
import { agentAs } from "../../model/agents.testKit.js";
import type { AgentStop } from "../../model/agentReading.js";
import { FAILED_HOLD_MS, FORK_TURN_WAIT_MS } from "./forks.js";
import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import type { QuestionAsk } from "../../model/conversationReadings.js";
import { TaskStore } from "./taskStore.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { CONDITION_GONE_NOTE, RUNNING_NOTE } from "../../model/forMaster.js";
import {
	escalationState,
	isDraft,
	isHeld,
	isOpen,
	isPending,
	TASK_CLOSED_NOTE,
} from "../../model/escalations.js";
import { DONE_YES } from "../../model/escalationKinds.js";
import { type Leftover, leftoverLine } from "../../model/tasks.js";
import { LeftoverWork } from "./taskEndings.js";
import { ROW_RULES, type Row } from "../../model/row.js";
import { troubleOn, troubleOpen } from "../../model/troubles.js";
import { agentRuns } from "../../model/memberState.js";
import { HANDOVER_MS } from "./handover.js";
import {
	newAgent,
	followed,
	noticesOf,
	troubleFor,
	ORCH,
	WORKER,
	OTHER,
	closeInStore,
	world,
	REC,
	BODY,
	REVIEW_BODY,
	troubles,
	HERE,
} from "./orchestratorWorld.testKit.js";

/**
 * The walk's seeds: `DEVHUB_WALK_SEEDS` (`100-249`, or `7,11`) when set, to
 * walk a range by hand; else `fixed`.
 */
function walkSeeds(fixed: readonly number[]): readonly number[] {
	const given = process.env["DEVHUB_WALK_SEEDS"];
	if (given === undefined || given === "") return fixed;
	return given.split(",").flatMap((part) => {
		const range = /^(\d+)-(\d+)$/u.exec(part.trim());
		if (range === null) return [Number(part)];
		const from = Number(range[1]);
		return Array.from(
			{ length: Number(range[2]) - from + 1 },
			(_, k) => from + k,
		);
	});
}

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
		"never finds a runnable task in no queue with fork handlers on, across random work, handler passes and failures (seed %i)",
		async (first) => {
			const random = drawn(first);
			const started: AgentId[] = [];
			const ends = new Map<
				string,
				{ done: (text: string) => void; fail: (why: Error) => void }
			>();
			const run: ReturnType<typeof world> = world({
				forks: {
					problem: () => undefined,
					start: () => {
						if (random(5) === 0)
							return Promise.reject(new Error("ssh stalled"));
						const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
						started.push(id);
						run.agents.push({
							id,
							name: "fork",
							workspaceId: aWorkspaceId("w"),
							status: "idle",
							close: "idle",
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: (id) =>
						new Promise((done, fail) => {
							ends.set(id, {
								done: (text: string) => {
									done({ over: true, text });
								},
								fail,
							});
						}),
					close: () => undefined,
				},
			});
			const tasks = [run.service.tasks.newTask({ title: "A" }).id];
			run.service.tasks.bindTask(tasks[0]!, WORKER);
			const live = () => started.filter((id) => ends.has(id));
			for (let step = 0; step < 200; step++) {
				const open = tasks.filter((id) => run.store.task(id) !== undefined);
				switch (random(9)) {
					case 0:
						run.status(WORKER, "working");
						break;
					case 1:
						run.status(WORKER, "idle");
						break;
					case 2: {
						const id = live()[random(Math.max(1, live().length))];
						if (id === undefined) break;
						const end = ends.get(id)!;
						ends.delete(id);
						run.status(id, "working");
						run.status(id, "idle");
						if (random(4) === 0) end.fail(new Error("gone"));
						else end.done("did");
						break;
					}
					case 3: {
						const id = open[random(Math.max(1, open.length))];
						if (id !== undefined)
							run.service.leaderTurns.leaderTurnActed({ tasks: [id] });
						break;
					}
					case 4:
						if (tasks.length < 3)
							tasks.push(
								run.service.tasks.newTask({ title: `T${String(step)}` }).id,
							);
						break;
					case 5: {
						const id = open[random(Math.max(1, open.length))];
						if (id === undefined) break;
						run.service.events.dispatch({
							type: "task.notice",
							task: { id, title: "x" },
							text: "メンバーを付けるか",
							conditions: [
								{
									subject: `task ${String(id)}`,
									kind: "start_member",
									marks: "none",
									text: "メンバーを付けるか",
								},
							],
						});
						break;
					}
					case 6:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					default:
						run.later(random(4) * 60_000);
				}
				await loopTurn();
				run.later(0);
				await loopTurn();
				expect(
					troubles(run)
						.filter(
							(b) => b.subject?.startsWith("devhub_bug unqueued ") === true,
						)
						.map((b) => b.title),
					`step ${String(step)}`,
				).toEqual([]);
			}
		},
	);

	// What DevHub asks of a leader it can do then (seen in use: a
	// start_member while the CLI refused every start, a screening of a
	// report already withdrawn). Checked as each message reaches a leader —
	// a fork's first message, or the router's — whatever queue or hold it
	// came through: a start_member or start_failed only while a start is
	// accepted (`startRefusal`), a screening only while its report waits for
	// one.
	it.each([3, 5, 8, 13, 21, 34, 55, 89])(
		"never asks a leader for what it cannot do then, across starts in flight, failed forks' holds and withdrawals (seed %i)",
		async (first) => {
			const random = drawn(first);
			const wrong: string[] = [];
			let step = 0;
			let ready = false;
			/** What was checked: the walk reaches each path it is for. */
			const seen = { notice: 0, screening: 0, routed: 0, kinds: 0 };
			const check = (to: string, text: string) => {
				const notice = text.includes("[task.notice] %");
				const screening = text.includes("[devhub.screening]");
				if (notice) seen.notice += 1;
				if (screening) seen.screening += 1;
				if ((notice || screening) && to === ORCH) seen.routed += 1;
				for (const [, id, kind] of text.matchAll(
					/\[task\.notice\] %(\d+)「[^」]*」 — \[(\w+)\]/gu,
				)) {
					seen.kinds += 1;
					const task = Number(id);
					if (
						(kind === "start_member" || kind === "start_failed") &&
						run.service.memberWords.startRefusal(taskId(task)) !== undefined
					)
						wrong.push(
							`step ${String(step)} ${to}: ${kind} on %${String(task)} while ${run.service.memberWords.startRefusal(taskId(task)) ?? ""}`,
						);
				}
				if (text.includes("[devhub.screening]"))
					for (const [, id] of text.matchAll(/escalation screen (\d+)/gu)) {
						const one = run.service.escalations.byId(escalationId(Number(id)));
						if (one === undefined || escalationState(one) !== "screening")
							wrong.push(
								`step ${String(step)} ${to}: screening of !${String(id)}, ${one === undefined ? "gone" : escalationState(one)}`,
							);
					}
			};
			const started: string[] = [];
			const ends = new Map<string, (over: boolean) => void>();
			const starts: { task: TaskId; end: (ok: boolean) => void }[] = [];
			let agents = 0;
			// What is raised is the task's draft, shown by the passes as in
			// the app (`drafts`).
			const run: ReturnType<typeof world> = world({
				drafts: true,
				taken: (agent) => {
					if (ready) check(agent, run.to.at(-1)?.text ?? "");
					return undefined;
				},
				runStart: (task) =>
					new Promise<string>((done, fail) => {
						starts.push({
							task,
							end: (ok) => {
								if (ok) done("started");
								else fail(new Error("command too long"));
							},
						});
					}),
				forks: {
					problem: () => undefined,
					start: (request) => {
						if (ready) check("fork", request.text);
						const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
						started.push(id);
						run.agents.push({
							id,
							name: "fork",
							workspaceId: aWorkspaceId("w"),
							status: "idle",
							close: "idle",
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: (id) =>
						new Promise((done) => {
							ends.set(id, (over) => {
								done({ over, text: over ? "did" : undefined });
							});
						}),
					close: () => undefined,
				},
			});
			ready = true;
			const tasks = [run.service.tasks.newTask({ title: "A" }).id];
			// A has a member from the start: it can raise reports.
			run.agents.push({
				id: anAgentId(`a0${"0".repeat(31)}`),
				name: "member",
				workspaceId: aWorkspaceId("w"),
				status: "idle",
				close: "idle",
				presentation: "gui",
			});
			run.service.tasks.bindTask(tasks[0]!, anAgentId(`a0${"0".repeat(31)}`));
			// Whatever the seed, the paths it is for are taken once first: a
			// member's report goes to screening, a task with no member to
			// start_member, and their forks never finish (failed twice, held, then
			// routed or dropped). The walk goes on from there.
			tasks.push(run.service.tasks.newTask({ title: "B" }).id);
			run.service.escalations.raise({
				origin: "member",
				kind: "question",
				taskId: tasks[0]!,
				title: "r",
				markdown: REVIEW_BODY,
				agentId: anAgentId(`a0${"0".repeat(31)}`),
			});
			await loopTurn();
			run.later(0);
			await loopTurn();
			for (let look = 0; look < 8; look += 1) {
				for (const [id, end] of ends) {
					ends.delete(id);
					end(false);
				}
				run.pass(FORK_TURN_WAIT_MS);
				await loopTurn();
			}
			run.pass(FAILED_HOLD_MS);
			await loopTurn();
			for (step = 0; step < 400; step++) {
				const open = tasks.filter((id) => run.store.task(id) !== undefined);
				const pick = () => open[random(Math.max(1, open.length))];
				switch (random(13)) {
					case 0:
						if (tasks.length < 4)
							tasks.push(
								run.service.tasks.newTask({ title: `T${String(step)}` }).id,
							);
						break;
					case 1: {
						// The leader starts a member, as start_member asks.
						const id = pick();
						if (
							id !== undefined &&
							run.service.memberWords.startRefusal(id) === undefined
						)
							run.service.memberWords.runBackground(id, newAgent(id));
						break;
					}
					case 2: {
						// A start comes up (its agent bound, or never seen), or fails.
						const one = starts.splice(random(Math.max(1, starts.length)), 1)[0];
						if (one === undefined) break;
						const outcome = random(3);
						// A task whose member is open takes no other (`memberInTheWay`).
						const task = run.store.task(one.task);
						if (
							outcome === 0 &&
							!run.agents.some((each) => each.id === task?.member)
						) {
							agents += 1;
							const id = `a${String(agents)}${"0".repeat(31)}`;
							run.agents.push({
								id: anAgentId(id),
								name: "member",
								workspaceId: aWorkspaceId("w"),
								status: "working",
								close: "idle",
								presentation: "gui",
							});
							run.service.tasks.bindTask(one.task, anAgentId(id));
						}
						one.end(outcome !== 2);
						break;
					}
					case 3: {
						// A fork ends: done, or failed (held, then routed).
						const id = [...ends.keys()][random(Math.max(1, ends.size))];
						if (id === undefined) break;
						const end = ends.get(id)!;
						ends.delete(id);
						end(random(3) !== 0);
						break;
					}
					case 4: {
						// A member raises a report for screening.
						const id = pick();
						const task = id === undefined ? undefined : run.store.task(id);
						const agent = task?.agents.at(-1)?.agentId;
						if (
							id !== undefined &&
							agent !== undefined &&
							!run.service.escalations
								.all()
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								)
						)
							run.service.escalations.raise({
								origin: "member",
								kind: "question",
								taskId: id,
								title: `r${String(step)}`,
								markdown: REVIEW_BODY,
								agentId: agent,
							});
						break;
					}
					case 5: {
						// An agent reports a trouble on a task: separate, or blocking it.
						const id = pick();
						if (id !== undefined && random(3) === 0)
							run.service.troubles.fileTrouble({
								taskId: id,
								blocking: random(2) === 0,
								title: `trouble ${String(step)}`,
								markdown: BODY,
								origin: "leader",
							});
						break;
					}
					case 6: {
						const id = pick();
						if (id !== undefined)
							run.store.setDeadline(
								id,
								run.clock.now() + 60_000,
								run.clock.now(),
							);
						break;
					}
					case 7:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					case 8: {
						const id = run.agents.filter((one) => one.id.startsWith("a"))[
							random(Math.max(1, agents))
						]?.id;
						if (id !== undefined)
							run.status(id, random(2) === 0 ? "working" : "idle");
						break;
					}
					case 9:
						run.pass(FAILED_HOLD_MS);
						break;
					case 10:
						run.pass(HANDOVER_MS);
						break;
					case 11: {
						// The person answers what is on the board, or handles a
						// trouble.
						const asked = run.service.escalations.all().find(isOpen);
						if (asked !== undefined)
							await run.service.answers.give(
								asked.id,
								asked.recommendation?.option ?? "すすめてよい",
							);
						else {
							const report = run.service.troubles.all().find(troubleOpen);
							if (report !== undefined)
								run.service.troubles.handleTrouble(
									report.id,
									random(2) === 0 ? "retry" : "close",
								);
						}
						break;
					}
					default:
						run.pass(random(4) * 60_000);
				}
				await loopTurn();
				run.later(0);
				await loopTurn();
			}
			const held = run.logs.filter(
				(line) =>
					line.includes("the orchestrator itself is sent what fork") ||
					/fork .* held: no longer needs attention/u.test(line),
			).length;
			expect(wrong).toEqual([]);
			// It reached what it is for, whatever the seed: notice turns and
			// screenings checked, failed forks' holds sent on or dropped.
			expect(seen.notice, "notice turns checked").toBeGreaterThan(0);
			expect(seen.kinds, "notices' kinds read").toBeGreaterThan(0);
			expect(seen.screening, "screenings checked").toBeGreaterThan(0);
			expect(held, "failed forks' holds routed or dropped").toBeGreaterThan(0);
		},
		30_000,
	);

	/** The steps in a row a held one may wait with nothing keeping it (each step runs a pass). */
	const HELD_FREE_STEPS = 2;

	/** The steps in a row a task held at leftovers may stand with nothing on it (each step runs a pass). */
	const BARE_STEPS = 2;

	it.each(walkSeeds([7, 11, 23, 101, 2024, 5623]))(
		"never finds a runnable task in no queue, nor more than one thing standing on a task, across random work, questions, troubles, modes, router turns and restarts (seed %i)",
		async (start) => {
			const random = drawn(start);
			/**
			 * The tasks whose cleanup, in this DevHub's run, never ends: cut
			 * short by the next restart (its close decided, written on the
			 * task, and closed by a pass after it).
			 */
			let hanging = new Set<number>();
			/**
			 * The tasks whose worktree holds work: the world's, kept
			 * across DevHub's restarts; drawn from a stream of its own, so the
			 * walk's other draws stay as they were.
			 */
			const left = new Set<number>();
			const aside = drawn(start * 7 + 1);
			const leftIn = (id: number): Leftover => ({
				root: `/w/%${String(id)}`,
				reason: "?? notes.md",
			});
			const finishTaskWork = (task: {
				readonly id: number;
				readonly discard?: true;
			}) => {
				// Work left holds the cleanup, nothing done (`LeftoverWork`).
				if (task.discard !== true && left.has(task.id))
					return Promise.reject(new LeftoverWork([leftIn(task.id)]));
				if (random(3) !== 0) return Promise.resolve(["済み"]);
				hanging.add(task.id);
				return new Promise<readonly string[]>(() => undefined);
			};
			// What is raised is the task's draft, shown by the passes as in
			// the app (`drafts`).
			/** The archive's lines: DevHub's, kept across its restarts. */
			const archive: string[] = [];
			/** What is left, read from the world (`readLeftovers`). */
			const readLeftovers = (task: { readonly id: number }) =>
				Promise.resolve(left.has(task.id) ? [leftIn(task.id)] : []);
			let run = world({
				drafts: true,
				finishTaskWork,
				readLeftovers,
				store: TaskStore.inMemory(undefined, archive),
			});
			/** Each task's title as last seen open, by number. */
			const titles = new Map<number, string>();
			const tasks = [run.service.tasks.newTask({ title: "A" }).id];
			run.service.tasks.bindTask(tasks[0]!, WORKER);
			const member = () =>
				run.agents.find((one) => one.id === WORKER) as {
					question?: QuestionAsk;
					stop?: AgentStop;
					sending?: boolean;
				};
			/** WORKER's CLI got going again (or was never stopped): no stop, nothing stuck queued. */
			const unstop = () => {
				delete member().stop;
				delete member().sending;
			};
			/**
			 * The person's words for task A sent while its member stood
			 * stopped, until they reached it; and the steps since the member
			 * got going again with them still not sent (they must go).
			 */
			let instructed: string | undefined;
			let goingFor = 0;
			// The words the router has taken so far (this DevHub's run).
			let routed = 0;
			// Each notice gone up to the master, by its condition: its trouble's number.
			const turned = new Map<string, number>();
			// The turns logged so far (this DevHub's run), and each task's
			// kind turned whose row has stood at every check since.
			let logged = 0;
			const stood = new Set<string>();
			/** Each escalation seen held under a trouble and not yet back or gone. */
			const held = new Set<EscalationId>();
			/**
			 * Each held escalation's steps in a row with nothing keeping it
			 * held: nothing standing on its task, its member and its raiser at
			 * rest, nothing of the member's waiting on the person.
			 */
			const heldFree = new Map<number, number>();
			/**
			 * Each task whose cleanup is held at leftovers: its steps
			 * in a row with nothing standing on it while nothing keeps it
			 * quiet — no report, no escalation, no turn about it.
			 */
			const bare = new Map<number, number>();
			/**
			 * Whether what an escalation or a report stands for reads true,
			 * read here off the walk's own facts (WORKER's CLI and the ledger),
			 * not the service's reader.
			 */
			const reads = (condition: {
				readonly subject: string;
				readonly kind: string;
				readonly marks: string;
			}): boolean => {
				const asked = member().question;
				switch (condition.kind) {
					case "question":
						return (
							asked !== undefined &&
							questionMarks(WORKER, asked.request) === condition.marks
						);
					case "question_untasked":
						return asked?.request === condition.marks;
					case "member_stopped":
						return member().stop !== undefined;
					case "no_progress":
						return (
							!run.agents.some(
								(one) => one.id === WORKER && agentRuns(agentAs(one)),
							) &&
							run.store
								.rows()
								.some(
									(row) =>
										row.kind === condition.kind &&
										row.marks === condition.marks,
								)
						);
					case "screening": {
						const one = run.service.escalations.byId(
							escalationId(Number(condition.marks.replace("!", ""))),
						);
						return (
							one !== undefined &&
							(escalationState(one) === "screening" || isHeld(one))
						);
					}
					case "task_stalled": {
						// DevHub's own count of its passes: from outside, an open
						// task nobody is seen at work on.
						const task = run.store.task(
							taskId(Number(condition.subject.replace(/^task /u, ""))),
						);
						return task !== undefined;
					}
					case "shared_cause":
						// The same, of any of the tasks on it.
						return run.store.tasks().length > 0;
					case "cleanup_leftovers": {
						// Off the task's own record, as DevHub reads it again.
						const id = Number(condition.subject.replace(/^task /u, ""));
						return (
							(run.store.task(taskId(id))?.cleanupHold?.leftovers.length ?? 0) >
							0
						);
					}
					default:
						if (ROW_RULES[condition.kind as RowKind] === undefined)
							throw new Error(`the walk reads no condition ${condition.kind}`);
						return run.store
							.rows()
							.some(
								(row) =>
									row.kind === condition.kind && row.marks === condition.marks,
							);
				}
			};
			/** The number of the trouble DevHub raised for `notice`'s condition. */
			const raisedFor = (notice: Row) => troubleFor(run, notice);
			/**
			 * Whether an escalation is open on task `id` (shown, in screening,
			 * a draft), or its member's CLI waits on the person: the task waits
			 * for the person, and nothing is told about it meanwhile.
			 */
			const escalatedOn = (id: TaskId) =>
				run.service.escalations
					.all()
					.some(
						(one) => one.taskId === id && (isPending(one) || isDraft(one)),
					) ||
				run.service.troubles
					.all()
					.some((one) => troubleOn(one, id) && troubleOpen(one)) ||
				member().question !== undefined;
			// The leader's rows about the router's open turns: the rungs of each.
			const carriedGiven = () => {
				const subjects = new Set(
					run.service.leaderTurns
						.forkList()
						.filter((one) => one.agentId === ORCH && one.state === "working")
						.flatMap((one) => one.tasks.map((n) => `task ${String(n)}`)),
				);
				return new Map(
					run.store
						.rows()
						.filter(
							(one) =>
								ROW_RULES[one.kind].first === "leader" &&
								subjects.has(one.subject),
						)
						.map((one) => [
							`${one.subject} ${one.kind} ${one.marks}`,
							one.rungs?.length ?? 0,
						]),
				);
			};
			for (let step = 0; step < 300; step++) {
				const stepRun = run;
				const stepAt = run.clock.now();
				// A closed task leaves the store (`task` is undefined then).
				const open = tasks.filter((id) => run.store.task(id) !== undefined);
				// Where a check fails: the seed (a report may cut the test's
				// name), the step, the mode, and who holds the member
				// (`taskHeldBy`).
				const at = (id: number) =>
					`seed ${String(start)} step ${String(step)} ${run.service.modes.mode} WORKER:${run.service.members.taskHeldBy(WORKER)?.as ?? "-"} %${String(id)}`;
				// Whether WORKER stood stopped as the step began (`AgentRoundReading.stop`).
				const stoppedAtStart = member().stop !== undefined;
				const toWorkerAtStart = run.to.filter(
					(one) => one.agent === WORKER,
				).length;
				// Now and then a task's worktree takes work left behind (the
				// agents' notes), or someone commits and pushes or removes it.
				if (aside(4) === 0) {
					const id = tasks[aside(tasks.length)]!;
					if (left.has(id)) left.delete(id);
					else left.add(id);
				}
				switch (random(13)) {
					case 0:
						// At work or at rest, its CLI asks nothing.
						delete member().question;
						unstop();
						run.status(WORKER, "working");
						break;
					case 1:
						delete member().question;
						unstop();
						run.status(WORKER, "idle");
						break;
					case 2:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					case 3: {
						const id = open[random(Math.max(1, open.length))];
						const free =
							id !== undefined &&
							!run.service.escalations
								.all()
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								);
						// Or the leader raises a withdrawn one of its again
						// (`escalation reraise`): its title and body written
						// whole again, every other field carried.
						const withdrawn = run.service.escalations
							.all()
							.filter(
								(one) =>
									one.taskId === id &&
									one.origin === "leader" &&
									one.withdrawn !== undefined,
							)
							.at(-1);
						if (free && withdrawn !== undefined && random(2) === 0) {
							const again = run.service.escalations.reraiseEscalation(
								withdrawn.id,
							);
							expect(
								{
									kind: again.kind,
									title: again.title,
									markdown: again.question.markdown,
									options: again.question.options,
									recommendation: again.recommendation,
									links: again.links,
								},
								`step ${String(step)}: !${String(again.id)} reraised from !${String(withdrawn.id)}`,
							).toEqual({
								kind: withdrawn.kind,
								title: withdrawn.title,
								markdown: withdrawn.question.markdown,
								options: withdrawn.question.options,
								recommendation: withdrawn.recommendation,
								links: withdrawn.links,
							});
						} else if (free && id !== undefined)
							run.service.escalations.raise({
								origin: "leader",
								kind: "question",
								recommendation: REC,
								taskId: id,
								title: `q${String(step)}`,
								markdown: BODY,
							});
						// One raised already: an agent finds DevHub wrong on the
						// task instead, blocking it (a trouble over an
						// escalation) — now and then a second report beside an
						// open one (it waits behind it).
						else if (
							id !== undefined &&
							(random(3) === 0 ||
								!run.service.troubles
									.all()
									.some((one) => one.taskId === id && troubleOpen(one)))
						)
							run.service.troubles.fileTrouble({
								taskId: id,
								blocking: true,
								title: `b${String(step)}`,
								markdown: BODY,
								origin: "leader",
							});
						break;
					}
					case 4: {
						const asked = run.service.escalations.all().find(isOpen);
						// A done report's 「完了」 closes its task, whatever stands
						// on it or its member (the decision is the task's).
						if (asked?.kind === "done" && random(2) === 0)
							await run.service.answers.give(asked.id, DONE_YES, DONE_YES);
						else if (asked !== undefined)
							await run.service.answers.give(asked.id, "すすめてよい");
						// The person handles a trouble: 再試行 or 閉じる, the
						// two buttons every report has.
						const report = run.service.troubles.all().find(troubleOpen);
						if (report !== undefined)
							run.service.troubles.handleTrouble(
								report.id,
								random(2) === 0 ? "retry" : "close",
							);
						break;
					}
					case 5:
						run.service.modes.setMode(
							(["full", "saving", "off"] as const)[random(3)]!,
						);
						break;
					case 6:
						if (tasks.length < 4)
							tasks.push(
								run.service.tasks.newTask({ title: `T${String(step)}` }).id,
							);
						break;
					case 7:
						if (open.length > 1) closeInStore(run, open.at(-1)!, "済み");
						break;
					case 8: {
						// A restart of DevHub, on the store as saved and read back
						// (tasks.json's round trip). Who holds each task is read off
						// the open agents alone (`holderOf`): the same after it.
						const held = run.service.members.taskHeldBy(WORKER);
						// What was cutting a cleanup short ends with this run.
						hanging = new Set();
						run = world({
							store: TaskStore.inMemory(
								tasksFromJson(
									JSON.parse(JSON.stringify(tasksJson(run.store.file))),
								),
								archive,
							),
							conversations: run.conversations,
							drafts: true,
							finishTaskWork,
							readLeftovers,
							// Its clock goes on from where the last run's stopped.
							start: run.clock.now(),
						});
						expect(
							run.service.members.taskHeldBy(WORKER),
							at(tasks[0]!),
						).toEqual(held);
						routed = 0;
						logged = 0;
						break;
					}
					case 9:
						// The member asks through its CLI, or its question goes.
						if (member().question === undefined)
							member().question = {
								request: requestId(`q${String(step)}`),
								questions: [
									aQuestion({
										id: "x",
										header: "どちら",
										text: "どちらにする?",
										allowsOther: true,
									}),
								],
							};
						else delete member().question;
						unstop();
						run.status(WORKER, "waiting");
						break;
					case 10:
						// A failure stops the member's conversation — its provider
						// says it is not signed in, or the turn failed — with or
						// without words queued for it that it cannot take; the
						// person's words for it may come meanwhile. Or its CLI
						// gets going again (Retry, its own notice), at rest.
						if (member().stop === undefined) {
							delete member().question;
							member().stop =
								random(2) === 0
									? {
											kind: "sign_in",
											reason: bothRead("OAuth token has expired"),
										}
									: {
											kind: "failed",
											reason: bothRead("API Error: 500 Overloaded"),
										};
							if (random(2) === 0) member().sending = true;
							run.status(WORKER, "error");
							const a = run.store.task(tasks[0]!);
							if (
								instructed === undefined &&
								a !== undefined &&
								random(2) === 0
							) {
								instructed = `stopped-${String(step)}`;
								run.service.memberWords.instruct(tasks[0]!, instructed);
							}
						} else {
							unstop();
							run.status(WORKER, random(2) === 0 ? "idle" : "working");
						}
						break;
					case 11: {
						// A task's work is declared done (`task done`): its done
						// report, a draft until its raiser stops — whatever else
						// stands on the task meanwhile (a stop, a ladder's report).
						const id = open[random(Math.max(1, open.length))];
						if (
							id !== undefined &&
							run.store.task(id)?.cleanupHold === undefined &&
							!run.service.escalations
								.all()
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								)
						)
							await run.inTurn(() =>
								run.service.endings.finishTask(id, {
									markdown: BODY,
									agentId: WORKER,
								}),
							);
						break;
					}
					default:
						if (random(4) === 0) {
							// A save keeps the records up to date (`TaskStore.observe`): who
							// holds each task is not its to say (`holderOf`).
							const held = run.service.members.taskHeldBy(WORKER);
							const followedNow = [WORKER, OTHER].filter(() => random(3) !== 0);
							run.store.observe(
								followedNow.map((id) => followed(id)),
								() => HERE,
								run.clock.now(),
								new Set(run.agents.map((one) => one.id)),
							);
							expect(
								run.service.members.taskHeldBy(WORKER),
								at(tasks[0]!),
							).toEqual(held);
						} else run.later(random(5) * 60_000);
				}
				run.later(0);
				// What settles in a microtask (a send the member could not
				// take, `MemberRuns`) settles before the checks, as in the app.
				await nextMoment();
				// The router's CLI: words written to it, it takes at its next
				// reading (its conversation's turn), works on, and ends.
				const toRouter =
					run.to.filter((one) => one.agent === ORCH).length +
					run.sent.filter((one) => one.startsWith("[task.notice]")).length;
				if (toRouter > routed) {
					routed = toRouter;
					// Counted when a turn is over, never while it runs: the
					// rows its open turns carry have not risen at its work.
					const carried = carriedGiven();
					run.status(ORCH, "working");
					run.later(0);
					for (const [row, given] of carriedGiven()) {
						const was = carried.get(row);
						if (was !== undefined)
							expect(given, `step ${String(step)} ${row}`).toBeLessThanOrEqual(
								was,
							);
					}
					run.status(ORCH, "idle");
					run.later(0);
				}
				// A turn the router carries is over once the router has read
				// its words back and is at rest: one still open started in
				// this step (behind one that just ended), never earlier.
				if (run === stepRun)
					for (const row of run.service.leaderTurns.forkList())
						if (row.agentId === ORCH && row.state === "working")
							expect(
								row.startedAt,
								`step ${String(step)} ${row.label}`,
							).toBeGreaterThanOrEqual(stepAt);
				// Level: a task whose close was decided (the master's 「完了」)
				// is closed by the pass after it, whatever stood on it, unless
				// its cleanup is still running in this run (cut short by the
				// next restart, and closed after it).
				for (const id of tasks) {
					const decided = run.store.task(id)?.cleanupHold;
					if (decided === undefined || decided.leftovers.length > 0) continue;
					expect(
						hanging.has(id),
						`${at(id)}: its ${decided.what} decided (${decided.why}), not closed`,
					).toBe(true);
				}
				const states = run.service.states.all();
				const wires = new Map(
					run.service.board.taskWires().map((one) => [one.id, one]),
				);
				// Ended with work left in its worktrees: never left with
				// nothing standing on it. The leader is told first; nobody
				// settling it, DevHub's report for the hold stands — raised
				// again by the next pass when the person closes it while the
				// hold reads — until the work is gone and the task closes.
				for (const id of tasks) {
					const task = run.store.task(id);
					const hold = task?.cleanupHold;
					if (
						task === undefined ||
						hold === undefined ||
						hold.leftovers.length === 0
					) {
						bare.delete(id);
						continue;
					}
					const state = states.get(id);
					const standing =
						run.service.troubles
							.all()
							.some(
								(one) =>
									troubleOpen(one) &&
									(one.taskId === id ||
										one.condition?.subject === `task ${String(id)}`),
							) ||
						run.service.escalations
							.all()
							.some(
								(one) => one.taskId === id && (isPending(one) || isDraft(one)),
							) ||
						// Its member's CLI asks the person (`beforePerson`).
						state?.kind === "answer";
					// Its cleanup running again (a 再試行), cut short in this run.
					const kept =
						hanging.has(id) ||
						state?.kind === "checking" ||
						state?.kind === "processing" ||
						state?.kind === "direct" ||
						(state?.kind === "waiting" && state.on.kind === "off") ||
						(run.service.modes.mode === "off" && task.pinned !== true);
					const steps = standing || kept ? 0 : (bare.get(id) ?? 0) + 1;
					bare.set(id, steps);
					expect(
						steps,
						`${at(id)}: held at leftovers (${hold.leftovers.map(leftoverLine).join("; ")}), nothing standing on it (${JSON.stringify(state)})`,
					).toBeLessThanOrEqual(BARE_STEPS);
				}
				for (const id of tasks) {
					const task = run.store.task(id);
					if (task === undefined) continue;
					// One thing stands on a task, ever: (escalations shown or in
					// screening, a CLI's prompt or question included) + (trouble
					// reports standing) ≤ 1 — in the store, and on the wire every
					// view reads.
					const pendingNow = run.service.escalations
						.all()
						.filter((one) => one.taskId === id && isPending(one)).length;
					const standingNow = run.service.troubles
						.all()
						.filter((one) => one.taskId === id && troubleOpen(one)).length;
					expect(
						pendingNow + Math.min(standingNow, 1),
						`${at(id)} ${String(pendingNow)} escalations and ${String(standingNow)} troubles stand`,
					).toBeLessThanOrEqual(1);
					const shownNow = wires.get(id);
					expect(
						(shownNow?.troubles?.length ?? 0) +
							(shownNow?.escalations ?? []).filter(
								(one) => one.state === "open" || one.state === "screening",
							).length,
						`${at(id)} on the wire`,
					).toBeLessThanOrEqual(1);
					// What a report held comes back once it is handled: held only
					// while a report is open on its task, or while its member,
					// the leader or the person's answer keeps any draft waiting.
					for (const one of run.service.escalations.all())
						if (one.taskId === id && isHeld(one) && !held.has(one.id))
							held.add(one.id);
					expect(states.has(id), at(id)).toBe(true);
					const state = states.get(id);
					// 放置 is never a resting state: something acts on it next, or
					// it is before the person.
					if (state?.kind === "neglected")
						expect(
							state.overdue,
							`${at(id)} 放置, nothing acting on it, no report open`,
						).toBeUndefined();
					// Left alone (`judge`): in direct talk, or off and not
					// pinned — whatever it shows (an escalation shown in off is
					// 回答待ち, its leader's notices still unsaid) — or ended,
					// its close decided and its cleanup running: its work is
					// over, nothing is told about it.
					const quiet =
						task.cleanupHold?.leftovers.length === 0 ||
						// A held one's cleanup run again (its report's 再試行),
						// cut short in this run: ended while it runs.
						hanging.has(id) ||
						state?.kind === "direct" ||
						(state?.kind === "waiting" && state.on.kind === "off") ||
						(run.service.modes.mode === "off" && task.pinned !== true);
					// A member's question in off is queued,
					// and said so: only in off, and never 回答待ち but for the
					// person's own escalation on the board.
					const queued = wires.get(id)?.questionQueued === true;
					if (queued)
						expect(
							run.service.modes.mode === "off" &&
								(state?.kind !== "answer" ||
									escalationsShown(run.service).some(
										(one) => one.taskId === id && one.state === "open",
									) ||
									run.service.troubles
										.all()
										.some((one) => one.taskId === id && troubleOpen(one))),
							`${at(id)} queued ${JSON.stringify(state)}`,
						).toBe(true);
					for (const notice of noticesOf(run, id)) {
						const where = `${at(id)} ${notice.kind}`;
						// A notice never given survives a pass only while the task
						// is not quiescent (`judge`): a leader turn about it or a
						// member's run (the one word hiding it), off, direct talk,
						// or an escalation open on it (whoever raised it).
						if (
							notice.rungs === undefined &&
							!escalatedOn(id) &&
							!quiet &&
							!(notice.kind === "question" && queued)
						)
							expect(
								state?.kind === "checking" || state?.kind === "processing",
								where,
							).toBe(true);
					}
				}
				// A member stopped by a failure is stopped, waiting on someone:
				// nothing reaches it, its task holds no slot (`max_running`),
				// and its stop stands on its task for the person as a trouble
				// report (it overrides what stands there).
				const stop = member().stop;
				if (stoppedAtStart && stop !== undefined && run === stepRun)
					expect(
						run.to.filter((one) => one.agent === WORKER).length,
						`step ${String(step)}: words reached WORKER while it stood stopped`,
					).toBe(toWorkerAtStart);
				if (stop !== undefined) {
					const own = run.service.members.taskHeldBy(WORKER);
					const live =
						own?.as === "member" ? run.store.task(own.task) : undefined;
					if (live !== undefined) {
						expect(
							run.service.board.wire().plan.run?.running ?? [],
							`${at(live.id)} a stopped member holds a slot`,
						).not.toContain(live.id);
						// Its stop stands on its task as DevHub's blocking trouble
						// report, one and only one, open — whatever else was
						// there (held under it) and whether or not the person
						// closed it a moment ago (raised again by the next pass).
						expect(
							run.service.troubles
								.all()
								.filter(
									(one) =>
										one.taskId === live.id &&
										one.condition?.kind === "member_stopped" &&
										one.condition.marks === agentMarks(WORKER) &&
										troubleOpen(one),
								)
								.map((one) => one.blocking),
							`${at(live.id)} the stop is not on its task`,
						).toEqual([true]);
					}
				}
				// Level both ways: no stop, no report standing for one.
				if (stop === undefined)
					expect(
						run.service.troubles
							.all()
							.filter(
								(one) =>
									one.condition?.kind === "member_stopped" &&
									one.condition.marks === agentMarks(WORKER) &&
									troubleOpen(one),
							)
							.map((one) => one.id),
						`step ${String(step)}: a stop report outlived its stop`,
					).toEqual([]);
				// Words for a stopped member are held, never dropped nor left
				// queued for ever: once it is going again and at its prompt
				// (a turn at work takes the person's words when it ends), they
				// reach it.
				// Ended (its close decided, or closed): the task's words go
				// with it, as the person's 「完了」 decided.
				const a = run.store.task(tasks[0]!);
				if (a === undefined || a.cleanupHold !== undefined)
					instructed = undefined;
				if (instructed !== undefined) {
					const reached = run.to.some(
						(one) => one.agent === WORKER && one.text.includes(instructed!),
					);
					const atPrompt =
						stop === undefined &&
						member().question === undefined &&
						run.agents.find((one) => one.id === WORKER)?.status === "idle";
					if (reached) {
						instructed = undefined;
						goingFor = 0;
					} else if (atPrompt) {
						goingFor += 1;
						expect(
							goingFor,
							`step ${String(step)}: the words held for WORKER never went (${instructed})`,
						).toBeLessThanOrEqual(2);
					}
				}
				// While its condition holds, a notice gone up to the master keeps
				// its number: DevHub's bug report for it stands until the person
				// handles it (then its ladder starts again).
				const now = new Map<string, Row>();
				for (const id of tasks)
					for (const notice of noticesOf(run, id))
						now.set(
							`${notice.subject}\t${notice.kind}\t${notice.marks}`,
							notice,
						);
				// A held one is never withdrawn by the report: it comes back by
				// the draft's promotion, or goes by a rule that ends any (its
				// member running, its task closed).
				for (const id of [...held]) {
					const one = run.service.escalations.byId(id);
					if (one === undefined) {
						held.delete(id);
						continue;
					}
					if (isDraft(one)) continue;
					held.delete(id);
					if (one.withdrawn !== undefined)
						expect(
							[RUNNING_NOTE, TASK_CLOSED_NOTE, CONDITION_GONE_NOTE],
							`${at(one.taskId)} !${String(id)} withdrawn: ${one.withdrawn.note ?? ""}`,
						).toContain(one.withdrawn.note);
					// Else it came back: shown again (and maybe answered since).
				}
				for (const [key, number] of [...turned]) {
					const notice = now.get(key);
					const answered =
						run.service.troubles.trouble(troubleId(number))?.handled !==
						undefined;
					if (notice === undefined || answered) {
						turned.delete(key);
						// Handled: once nobody works on the task again, a row
						// still standing is raised again — no clock holds it.
						const [subject, kind] = key.split("\t");
						stood.delete(`${subject!.replace(/^task /u, "")} ${kind!}`);
					} else
						expect(raisedFor(notice), `${at(tasks[0]!)} ${key}`).toBe(number);
				}
				for (const [key, notice] of now) {
					const number = raisedFor(notice);
					if (number !== undefined) turned.set(key, number);
				}
				// Nor is one turned again while its row stood all along: a
				// row that left the board and came back between two checks.
				for (const line of run.logs.slice(logged)) {
					const one = /^\[event\] %(\d+): (\S+) not settled/u.exec(line);
					if (one === null) continue;
					const key = `${one[1]!} ${one[2]!}`;
					expect(stood.has(key), `${at(tasks[0]!)} ${key} turned again`).toBe(
						false,
					);
					stood.add(key);
				}
				logged = run.logs.length;
				// Closed is not gone: every task that was is open, or
				// is what it was in the archive — its title, how and when it
				// ended —, its number never given again; every escalation
				// that was is held, or there.
				for (const task of run.store.tasks()) titles.set(task.id, task.title);
				const { nextTask, nextEscalation } = run.store.file;
				for (let id = taskId(1); id < nextTask; id = taskId(id + 1)) {
					if (run.store.task(id) !== undefined) continue;
					const was = run.service.closed({ kind: "task", id });
					expect(
						was,
						`${at(tasks[0]!)} %${String(id)} closed, not in the archive`,
					).toMatchObject({
						kind: "task",
						id,
						...(titles.has(id) ? { title: titles.get(id) } : {}),
					});
					expect(["完了", "外す"]).toContain(
						was?.kind === "task" ? was.how : "",
					);
				}
				for (
					let id = escalationId(1);
					id < nextEscalation;
					id = escalationId(id + 1)
				)
					if (run.service.escalations.all().every((one) => one.id !== id))
						expect(
							run.service.closed({ kind: "escalation", id }),
							`${at(tasks[0]!)} !${String(id)} closed, not in the archive`,
						).toMatchObject({ kind: "escalation", id });
				// The ladder run out: its report is raised with the last
				// words of each agent it told — none unknown, as every rung now
				// names whom it went to.
				for (const one of run.service.troubles.all()) {
					if (ranOut(one) === undefined) continue;
					expect(
						one.record,
						`${at(one.taskId)} trouble ${String(one.id)}: the last words of its ladder`,
					).toContain("## 最後のセリフ");
					expect(one.record).not.toContain("誰に伝えたか記録がない");
				}
				for (const key of [...stood]) {
					const [id, kind] = key.split(" ");
					// Work gone from the worktree now, and left there again before
					// the board is read next, holds the cleanup afresh, on a row
					// of its own.
					const gone =
						kind === "cleanup_leftovers" && !left.has(taskId(Number(id)));
					if (
						gone ||
						!noticesOf(run, taskId(Number(id))).some((one) => one.kind === kind)
					)
						stood.delete(key);
				}
				// Principle 1, level: nothing raised for a condition stands —
				// shown, in screening, a draft or held — nor a report for one
				// open, while its condition reads false.
				for (const one of run.service.escalations.all()) {
					if (one.condition === undefined) continue;
					if (!isPending(one) && !isDraft(one)) continue;
					expect(
						reads(one.condition),
						`step ${String(step)}: !${String(one.id)} (${escalationState(one)}) stands for ${one.condition.kind} ${one.condition.marks}, read false`,
					).toBe(true);
				}
				for (const one of run.service.troubles.all())
					if (troubleOpen(one) && one.condition !== undefined)
						expect(
							reads(one.condition),
							`step ${String(step)}: trouble ${String(one.id)} open for ${one.condition.kind} ${one.condition.marks}, read false`,
						).toBe(true);
				// A held one comes back within a few passes once nothing keeps
				// it: nothing outranks it on its task, its member and its raiser
				// at rest and the member's run not on its way (the task not
				// 処理中: words sent to it run it, which ends the held one too),
				// the member asking the person nothing.
				const atRest = (id: string | undefined) => {
					const agent = run.agents.find((one) => one.id === id);
					return agent === undefined || agent.status === "idle";
				};
				for (const one of run.service.escalations.all()) {
					if (!isHeld(one)) {
						heldFree.delete(one.id);
						continue;
					}
					// Its task ended (its close decided, its cleanup running):
					// nothing comes back on it, it goes with the task.
					const free =
						run.store.task(one.taskId)?.cleanupHold === undefined &&
						!run.service.troubles
							.all()
							.some(
								(each) => each.taskId === one.taskId && troubleOpen(each),
							) &&
						!run.service.escalations
							.all()
							.some((each) => each.taskId === one.taskId && isPending(each)) &&
						atRest(WORKER) &&
						atRest(one.raisedBy) &&
						run.service.states.all().get(one.taskId)?.kind !== "processing" &&
						member().question === undefined &&
						member().stop === undefined;
					const steps = free ? (heldFree.get(one.id) ?? 0) + 1 : 0;
					heldFree.set(one.id, steps);
					expect(
						steps,
						`step ${String(step)}: !${String(one.id)} held with nothing keeping it (${run.service.modes.mode}, ${JSON.stringify(one.draft)})`,
					).toBeLessThanOrEqual(HELD_FREE_STEPS);
				}
				// A notice the leader's turns did not settle goes to the master as
				// a trouble (the leader here never acts); what DevHub raises
				// on a CLI's prompt or question is the person's — a managed
				// agent's on no task too, once its task has closed
				// (`question_untasked`); any other escalation of DevHub's open
				// is a trouble (a member stopped by a failure is a trouble, never
				// an escalation).
				expect(
					troubles(run)
						.filter((one) => one.state === "open" || one.state === "screening")
						.filter((one) => {
							const kind = one.subject?.split(" ")[0] ?? "";
							return !(
								kind === "permission" ||
								kind === "question" ||
								(kind === "question_untasked" &&
									run.service.members.taskHeldBy(WORKER) === undefined)
							);
						})
						.map((one) => `${one.subject ?? ""} ${one.title}`)
						.join(" | "),
					at(tasks[0]!),
				).toBe("");
			}
			// Held at the end only under a report still open on its task, or
			// as any draft waits, behind an escalation shown there — once a
			// pass with nobody acting has run: the walk may end on a step that
			// keeps every draft waiting a pass (the person's words just handed
			// to the member, its task 処理中: `#promoteDrafts`).
			run.later(60_000);
			await nextMoment();
			for (const id of held) {
				const one = run.service.escalations.byId(id);
				if (one === undefined || !isHeld(one)) continue;
				expect(
					run.service.troubles
						.all()
						.some((each) => each.taskId === one.taskId && troubleOpen(each)) ||
						run.service.escalations
							.all()
							.some((each) => each.taskId === one.taskId && isPending(each)),
					`!${String(id)} held at the end with nothing standing on %${String(one.taskId)}`,
				).toBe(true);
			}
		},
		30_000,
	);
});
