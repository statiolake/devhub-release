/**
 * `agent child`: an Agent asks a child of its own for a part of its work
 * (`main/shell/childAgents.ts`), and the child's answer is the command's.
 */

import { standing } from "../../../standing.js";
import { sendLine } from "../words/agent.js";
import { isSessionId } from "../../../../model/ids.js";
import { shortId } from "../../../../model/idNames.js";
import { isOwnSession } from "../../../../model/ownSessions.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	MAX_AGENT_WAIT_SECONDS,
	NEEDS_TASK_TEXT,
} from "../../../../model/verbCards.js";
import {
	type Child,
	childAnswerSaid,
	type ChildAnswer,
} from "../../../shell/childAgents.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellCommand } from "../command.js";
import type { TellAnswer, TellClock, TellPorts } from "../ports.js";
import {
	modelFits,
	requiredFollowed,
	requiredProfile,
	startableProfile,
} from "../startProfile.js";

type Ports = Pick<
	TellPorts,
	| "workspaces"
	| "children"
	| "knownSession"
	| "modelOf"
	| "profiles"
	| "sessionPresent"
>;

export function agentChildVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"agent-child"> {
	return {
		"agent-child": (command, call) => child(ports, clock, call, command),
	};
}

async function child(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	command: Extract<TellCommand, { verb: "agent-child" }>,
): Promise<TellAnswer> {
	const parent = call.callerAgent(["agent", "child"]);
	if (command.text.trim() === "") throw new Refusal(`${NEEDS_TASK_TEXT}。`);
	if (isOwnSession(parent.meta))
		throw new Refusal(
			"子エージェントを始められるのは、サイドバーに自分の行があるエージェントだけです。ここは別のエージェントの会話の中で動くセッションなので、何も始めていません。自分で進めるか、要ることを最後の返答に書いて番を終えてください。",
		);
	// What it must be given its card says: here, only what is wrong.
	const wrong: string[] = [];
	const profile = requiredProfile(
		ports,
		clock,
		call,
		command.profile ?? parent.profile.id,
		wrong,
	);
	startableProfile(ports, clock, call, profile, undefined, wrong);
	requiredFollowed(profile, "--text", wrong);
	modelFits(profile, command.model, wrong);
	if (wrong.length > 0) throw new Refusal(wrong.join("\n"));
	const workspace = call.workspaceOf(parent);
	const profileId = profile!.id;
	const { resume } = command;
	if (resume !== undefined) {
		if (!isSessionId(resume))
			throw new Refusal(
				`${JSON.stringify(resume)} はセッションの id ではありません。閉じた子の答えの末尾にある --resume の値を渡してください。`,
			);
		// A session an Agent runs, or came to run while its CLI was asked, is
		// that Agent's: it would be closed as a child.
		const free = standing(() => {
			const live = ports.knownSession(profileId, resume).liveAgentId;
			if (live !== undefined)
				throw new Refusal(
					`セッション ${resume} はエージェント ${live} が動かしています。いま伝えるなら ${sendLine(shortId(live))} を使ってください。何も始めていません。`,
				);
		});
		if (!free.after(await ports.sessionPresent(workspace, profileId, resume)))
			throw new Refusal(
				`${workspace.root} で動いたセッション ${resume} は、プロファイル ${profileId} の CLI に残っていません。別のプロファイルで動いた子なら、答えの末尾にある --profile も付けてください。残っていなければ、--resume を外して新しい子に頼んでください。何も始めていません。`,
			);
	}
	// The parent's own, carried on, where the child runs on its profile.
	const own =
		profileId === parent.profile.id ? ports.modelOf(parent) : undefined;
	const model =
		command.model !== undefined
			? { name: command.model, chosen: true }
			: own !== undefined
				? { name: own, chosen: false }
				: undefined;
	const started = await ports.children.start({
		parent,
		workspaceId: workspace.id,
		profileId,
		text: command.text,
		...(command.name === undefined ? {} : { name: command.name }),
		...(model === undefined ? {} : { model }),
		...(resume === undefined ? {} : { resume }),
	});
	const answer =
		command.background === true
			? undefined
			: await answered(started, call.caller?.asker?.gone);
	if (answer === undefined) {
		ports.children.tellParent(parent.id, started);
		return {
			message: `子エージェント「${started.name}」(${shortId(started.id)}) が作業しています。終わると、答えがメッセージで届きます。待たずに、ほかにすることを進めるか、番を終えてください。`,
			data: { agentId: started.id, name: started.name, answered: false },
		};
	}
	return {
		message: childAnswerSaid(answer),
		data: {
			agentId: started.id,
			name: started.name,
			answered: answer.outcome.kind === "answered",
			...(answer.outcome.kind === "answered"
				? { answer: answer.outcome.text }
				: { failure: answer.outcome.why }),
			session: answer.session ?? null,
		},
	};
}

/** The child's answer; undefined once the command that asked is gone, or has waited its longest. */
async function answered(
	child: Child,
	gone: AbortSignal | undefined,
): Promise<ChildAnswer | undefined> {
	let over = (): void => undefined;
	const givenUp = new Promise<undefined>((resolve) => {
		over = () => {
			resolve(undefined);
		};
	});
	const longest = setTimeout(over, MAX_AGENT_WAIT_SECONDS * 1000);
	if (gone?.aborted === true) over();
	gone?.addEventListener("abort", over);
	try {
		return await Promise.race([child.answer, givenUp]);
	} finally {
		clearTimeout(longest);
		gone?.removeEventListener("abort", over);
	}
}
