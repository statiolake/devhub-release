/**
 * Who may run each verb of `devhub --tell`, written down (`whoMayRun.test.ts`,
 * `pins/callers.txt`): one line of every verb, and of every form of one that is
 * held to something of its own, run by every kind of caller. What a verb then
 * does is tested beside it (`verbs/`).
 */

import type { TaskId } from "../../../model/ids.js";
import { ownSessionMeta } from "../../../model/ownSessions.js";
import {
	aGateId,
	anAgentId,
	anEscalationId,
	aWorkspaceId,
	anEscalationNumber,
	aTaskId,
} from "../../../model/ids.testKit.js";
import { workspaceRoot } from "../../../model/location.js";
import { Refusal } from "../../../model/refusal.js";
import { onlyReads } from "../../../model/verbCards.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import { tellCaller, type TellCaller } from "./caller.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import type { TellCommand } from "./command.js";
import { BROWSER_LINES, shellWords } from "./pinnedLines.testKit.js";
import { tellFromWords } from "./request.js";
import { TellService } from "./service.js";
import {
	agent,
	FakePorts,
	ORCHESTRATOR,
	question,
	workspace,
} from "./service.testKit.js";
import {
	THIS_MACHINE,
	machineOfHost,
	machineId,
} from "../../../model/machineId.js";

export const MEMBER = anAgentId("dddd4444-0000-4000-8000-000000000000");
const HELPER = anAgentId("eeee5555-0000-4000-8000-000000000000");
const OWN = anAgentId("0000aaaa-0000-4000-8000-000000000000");
const FORK = "ffff6666-0000-4000-8000-000000000000";
const SCREENER = "ffff7777-0000-4000-8000-000000000000";
const CHECKER = "ffff8888-0000-4000-8000-000000000000";
const OVER = "dead0001-0000-4000-8000-000000000000";
const FAR = anAgentId("99990000-0000-4000-8000-000000000000");

export const TARGET = anAgentId("aaaa1111-0000-4000-8000-000000000000");

/** Closed, its number known from the archive alone. */
const SCREENED = anEscalationId(1);

/** Of the first task (`task`), and of an escalation and a gate that are gone. */
const forksOf = (taskId: TaskId): Readonly<Record<string, SessionContext>> => ({
	[FORK]: { role: "handler", taskId, delivery: "fork-1" },
	[SCREENER]: {
		role: "handler",
		taskId,
		escalationId: SCREENED,
		screening: [SCREENED],
		delivery: "fork-2",
	},
	[CHECKER]: { role: "gate-check", gateId: aGateId(1), delivery: "fork-3" },
});

const terminal = parsePaneOrigin(
	"local\tf0000000-0000-4000-8000-000000000001\tnone",
)!;
const NOT_KNOWN = {
	kind: "none",
	reason: "この devhub は外で動いています",
} as const;
const from = (id: string, machine = "local"): TellCaller =>
	tellCaller({
		origin: `${machine}\tf0000000-0000-4000-8000-000000000001\t${id}`,
		machine: machineId(machine),
	});

export const CALLERS: Readonly<Record<string, TellCaller | undefined>> = {
	window: undefined,
	terminal: { ...terminal, proof: { kind: "terminal" } },
	"terminal, not known": { ...terminal, proof: NOT_KNOWN },
	outside: {
		...tellCaller({ origin: undefined, machine: THIS_MACHINE }, "script"),
		proof: NOT_KNOWN,
	},
	"own Agent": from(OWN),
	"own Agent's terminal": { ...from(OWN), opened: true },
	member: from(MEMBER),
	helper: from(HELPER),
	leader: from(ORCHESTRATOR),
	fork: from(FORK),
	"screening fork": from(SCREENER),
	"gate-check fork": from(CHECKER),
	"fork that is over": from(OVER),
	"host's terminal": {
		...tellCaller({
			origin: "ssh:box\tf0000000-0000-4000-8000-000000000041\tnone",
			machine: machineOfHost("box"),
		}),
		proof: NOT_KNOWN,
	},
	"host's Agent": tellCaller({
		origin: `ssh:box\tf0000000-0000-4000-8000-000000000041\t${FAR}`,
		machine: machineOfHost("box"),
	}),
};

const CARD = "https://github.com/o/app/issues/1";

const LINES = `
skill
settings check
workspace list
workspace show f0000000-0000-4000-8000-000000000001
workspace open /src/other
workspace manage f0000000-0000-4000-8000-000000000001
workspace close f0000000-0000-4000-8000-000000000002
profile list
agent list
agent show ${TARGET}
agent new --workspace f0000000-0000-4000-8000-000000000001 --profile claude --unmanaged
agent manage ${TARGET}
agent rename ${TARGET} Name
agent meta ${TARGET} set role reviewer
agent meta ${TARGET}
agent read ${TARGET}
agent send ${TARGET} --text hello
agent child --text look
agent interrupt ${TARGET}
agent ask ${TARGET} --text which
agent goal ${TARGET} --text finish
agent loop ${TARGET} --every 10m --text look
agent requests ${TARGET}
agent answer ${TARGET} req-1 --option 1
agent forward ${TARGET} req-1
agent wait ${TARGET} --timeout 1
agent wait --any ${TARGET} --timeout 1
agent stop ${TARGET}
agent restart ${TARGET}
session list
session meta s1 --profile claude set role reviewer
agent resume s1
group ask someone
group show f0000000-0000-4000-8000-000000000001
issue actions
issue assign ${CARD} --root --editor-only
${BROWSER_LINES}
pane list
pane split right
term type self make
term capture self
usage
usage --by task
secrets set devhub://local/api-key
secrets list
secrets refs
secrets logins add devhub://web/example --origin https://a.example.test --user alice
secrets logins edit devhub://web/example --user bob
secrets logins remove devhub://web/example
secrets logins list
secrets exec --stdin devhub://local/header -- curl https://api.example.com/
secrets askpass 'password: '
secrets approve
secrets approve q1
secrets log
secrets migrate
secrets delete devhub://local/api-key
agent-access ${TARGET}
agent-access ${TARGET} private=on
agent-access ${TARGET} private=off
agent-access ${TARGET} --settings
extensions list
extensions update
extensions forget o/r
command list
run refresh_repositories
focus ${TARGET}
debug keys
perf
debug cpu-profile
notify --text done
link task 1
board
status %1
task new --title T
task edit 1 --title T
task deadline 1 2026-11-10
task after 1 2
task before 1 2
task deps set 1=2
task priority set 1 2
task plan
task gate new --before 1 --until time:2026-11-10T09:00Z --expect 3d
task gate new --before 1 --until 'changed:acme/web#9' --expect 3d --by agent=${MEMBER}
task gate pass g1
task gate wait g1 --note later
task gate edit g1 --expect 2h
task gate remove g1
task link 1 https://github.com/o/app/pull/2
task unlink 1 https://github.com/o/app/pull/2
task bind 2 ${TARGET}
task unbind 1 ${MEMBER}
task done 1 --body B --no-visual-appropriate
task drop 1
task cleanup 1
task show 1
task list
task workflow enter 1 review
escalation new --task 1 --title T --body B --no-visual-appropriate --agent ${MEMBER}
trouble new --title T --body B --task 1
trouble list
trouble show 1
trouble edit 1 --title T
trouble separate 1
trouble screen 1 answer --text T --reason found
trouble screen 1 release --reason other
escalation reraise 1
escalation show 1
escalation list
escalation edit 1 --title T
escalation screen 1 release --reason money
escalation screen 1 answer --text go --reason before
escalation withdraw 1
memory show
memory edit 1 --text line
memory forget 1
orchestrator start --root /w
orchestrator status
orchestrator stop
orchestrator restart
orchestrator mode
orchestrator mode off
orchestrator pause
orchestrator resume
orchestrator recheck
orchestrator forks
orchestrator forks stop fork-3
orchestrator forks drop --all-waiting
orchestrator events
orchestrator emit --type custom.deploy --text out
orchestrator timer list
`;

export const CALLED_LINES: readonly string[] = LINES.split("\n").filter(
	(line) => line !== "",
);

export function commandOf(line: string): TellCommand {
	const words = tellFromWords(
		shellWords(line),
		"/work",
		"/home/user",
		"piped\n",
	);
	if (words.kind !== "tell")
		throw new Error(`${line}: ${JSON.stringify(words)}`);
	return words.command;
}

const BROWSER_ASKED = "browser を呼ぶ";

/**
 * A leader, its forks, a member, a helper, an Agent of the person's, one on a
 * host.
 */
async function world(given: { readonly grants: readonly string[] }) {
	const ports = new FakePorts();
	const { service } = ports;
	ports.spaces = [
		workspace({
			agents: [
				agent({
					id: TARGET,
					name: "Target",
					status: "waiting",
					meta: { role: "reviewer" },
				}),
				agent({ id: OWN, name: "Own" }),
				agent({ id: MEMBER, name: "Member", managed: true }),
				agent({ id: HELPER, name: "Helper", managed: true }),
				agent({ id: ORCHESTRATOR, name: "Leader" }),
				...Object.keys(forksOf(aTaskId(1))).map((id) =>
					agent({ id: anAgentId(id), name: `Fork ${id[4]!}` }),
				),
				agent({
					id: anAgentId(OVER),
					name: OVER,
					meta: ownSessionMeta("delivery", ORCHESTRATOR),
				}),
			],
		}),
		workspace({
			id: aWorkspaceId("f0000000-0000-4000-8000-000000000002"),
			name: "other",
			root: workspaceRoot("/src/other"),
			agents: [],
		}),
		workspace({
			id: aWorkspaceId("f0000000-0000-4000-8000-000000000041"),
			name: "far",
			root: workspaceRoot("/srv/far"),
			machine: machineOfHost("box"),
			agents: [
				agent({
					id: FAR,
					name: "Far",
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000041"),
				}),
			],
		}),
	];
	ports.conversations.get(TARGET)!.pending = [question];
	ports.past.set("claude", []);
	// Told at once: the board is drawn for each change told.
	const first = ports.store.transaction(() => {
		const { id } = service.tasks.newTask({ title: "一" });
		service.tasks.newTask({ title: "二" });
		service.tasks.bindTask(id, MEMBER);
		ports.store.setOrchestrator(ORCHESTRATOR);
		return id;
	});
	service.leaderTurns.assign(ORCHESTRATOR);
	ports.store.escalationNumber = (id) =>
		id === SCREENED ? anEscalationNumber(1) : undefined;
	const forks = forksOf(first);
	const asked: string[] = [];
	ports.forks = { isFork: (id) => Object.hasOwn(forks, id) };
	service.leaderTurns.forkContext = (id) => forks[id];
	service.lines.tellLeader = (_task, text) => {
		asked.push(
			text.includes("を求めています") ? "リーダーに頼む" : "リーダーに伝える",
		);
	};
	Object.assign(ports, {
		browser: {
			run: () => {
				asked.push(BROWSER_ASKED);
				return Promise.resolve({ message: "browser", data: null });
			},
			grants: () => given.grants,
			held: () => ({ on: [], here: [] }),
			setGrant: () => undefined,
			resetGrants: () => undefined,
		},
	});
	// A wait is over at once: each look at the clock is a second later.
	let now = 0;
	return {
		ports,
		tell: new TellService(ports, { now: () => (now += 1000) }),
		asked,
	};
}

/**
 * A world nothing has happened in, for the next that is given the same: what
 * only reads, what is refused, and what the browser is asked (it only says
 * so here) leave it so.
 */
let untouched:
	| {
			readonly given: string;
			readonly world: Awaited<ReturnType<typeof world>>;
	  }
	| undefined;

export async function answered(
	command: TellCommand,
	caller: TellCaller | undefined,
	given: {
		readonly grants?: readonly string[];
		readonly directTalk?: true;
		/** What it answers, in place of that it runs. */
		readonly words?: true;
	} = {},
): Promise<string> {
	const { grants = [], directTalk = false } = given;
	const key = JSON.stringify([grants, directTalk]);
	const found = untouched?.given === key ? untouched.world : undefined;
	untouched = undefined;
	const made = found ?? (await world({ grants }));
	const { ports, tell, asked } = made;
	if (found === undefined && directTalk)
		ports.service.directTalk.setDirectTalk(MEMBER, true);
	const before = ports.store.file;
	let said: string;
	let refused = false;
	try {
		const { message } = await tell.run(command, caller);
		said = given.words === true ? message : "動く";
	} catch (error) {
		// What is no refusal is a fake this world does not give: its verb ran.
		refused = error instanceof Refusal;
		said = error instanceof Refusal ? `「${error.message}」` : "動く";
	}
	const others = [
		...ports.beyondHostAsked.map(({ about }) => `ホストの外を聞く (${about})`),
		...ports.overAsked.map(() => "ほかのエージェントのことを聞く"),
		...asked,
	];
	if (
		(refused || onlyReads(command.verb) || asked.includes(BROWSER_ASKED)) &&
		ports.store.file === before
	) {
		for (const each of [ports.beyondHostAsked, ports.overAsked, asked])
			each.length = 0;
		untouched = { given: key, world: made };
	}
	return [...others, said].join("、");
}

export async function byCaller(
	line: string,
	command: TellCommand,
	callers: Readonly<Record<string, TellCaller | undefined>> = CALLERS,
	given: Parameters<typeof answered>[2] = {},
): Promise<string> {
	const alike = new Map<string, string[]>();
	for (const [name, caller] of Object.entries(callers)) {
		const answer = await answered(command, caller, given);
		alike.set(answer, [...(alike.get(answer) ?? []), name]);
	}
	return [
		`$ ${line}`,
		...[...alike].map(([answer, names]) =>
			alike.size === 1
				? `  だれでも: ${answer}`
				: `  ${names.join(", ")}: ${answer}`,
		),
	].join("\n");
}
