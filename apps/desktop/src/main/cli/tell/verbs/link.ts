/**
 * `link …`: `devhub:` links (`model/devhubLink.ts`), made here and checked in
 * what an escalation or a finished task says.
 */

import { isSessionId } from "../../../../model/ids.js";
import { isThisMachine } from "../../../../model/machineId.js";
import {
	typedTaskId,
	typedEscalationId,
} from "../../../../model/tellArguments.js";
import {
	DEVHUB_LINK_FORMS,
	formatDevhubLink,
	isDevhubLink,
	owningWorkspace,
	parseDevhubLink,
	type DevhubLink,
} from "../../../../model/devhubLink.js";
import { failureText } from "../../../../model/failure.js";
import type { TellCommand } from "../command.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { devhubLinksIn } from "../../../../model/devhubLink.js";
import { Refusal } from "../../../../model/refusal.js";

type Ports = Pick<TellPorts, "sessionAgent" | "pathKind" | "workspaces">;

export function linkVerbs(ports: Ports): VerbTable<"link"> {
	return {
		link: (command, call) => makeLink(ports, call, command),
	};
}

/**
 * An escalation's `--link`s, each `devhub:` one checked against what is
 * open and written canonically (an http(s) one is the model's to check),
 * and the `devhub:` links its Markdown body makes, checked the same way.
 * A link that is not a `devhub:` link's shape is refused (how it is
 * written); one that leads nowhere now is never a refusal of the whole
 * report: a `--link` is left out, a link in the body left as written,
 * and each is said (`dropped`, in words) to the caller and the screener.
 */
export async function checkedLinks(
	ports: Ports,
	call: TellCall,
	links: readonly string[],
	markdown: string,
): Promise<{
	readonly links: readonly string[];
	readonly dropped: readonly string[];
}> {
	const checked: string[] = [];
	const dropped: string[] = [];
	for (const link of links) {
		if (!isDevhubLink(link)) {
			checked.push(link);
			continue;
		}
		const target = await checkedLink(ports, call, link);
		if (target.ok) checked.push(target.link);
		else
			dropped.push(
				`--link ${link} は行き先がない (${target.reason}) ので、リンクから外しました。`,
			);
	}
	for (const link of devhubLinksIn(markdown)) {
		const target = await checkedLink(ports, call, link);
		if (!target.ok)
			dropped.push(
				`本文のリンク ${link} は行き先がありません (${target.reason})。`,
			);
	}
	return { links: checked, dropped };
}

/**
 * A `devhub:` link to something open, canonically; refused when it is
 * not a link's shape, and said (`ok: false`) when it leads nowhere now.
 */
async function checkedLink(
	ports: Ports,
	call: TellCall,
	text: string,
): Promise<
	| { readonly ok: true; readonly link: string }
	| { readonly ok: false; readonly reason: string }
> {
	const parsed = parseDevhubLink(text);
	if (!parsed.ok)
		throw new Refusal(
			`${JSON.stringify(text)} は正しい devhub: リンクではありません: ${parsed.problem} devhub: リンクは次のどれかです:\n${DEVHUB_LINK_FORMS.map((form) => `  ${form}`).join("\n")}\ndevhub --tell link … で作れます。`,
		);
	try {
		return {
			ok: true,
			link: formatDevhubLink(await linkTarget(ports, call, parsed.link)),
		};
	} catch (error: unknown) {
		return {
			ok: false,
			reason: failureText(error),
		};
	}
}

/** The link, naming what is open by its id; refused when nothing is. */
async function linkTarget(
	ports: Ports,
	call: TellCall,
	link: DevhubLink,
): Promise<DevhubLink> {
	switch (link.kind) {
		case "agent":
			return { kind: "agent", agent: call.agent(link.agent).id };
		case "workspace":
			return {
				kind: "workspace",
				workspace: call.workspace(link.workspace).id,
			};
		case "task":
			return { kind: "task", id: call.task(link.id).id };
		case "escalation":
			return { kind: "escalation", id: call.escalation(link.id).id };
		case "orchestrator":
			return link;
		case "session": {
			if ((await ports.sessionAgent(link.session)) === undefined)
				throw noAgentOf(link.session);
			return link;
		}
		case "file": {
			const all = ports.workspaces();
			const machine = call.caller?.machine;
			const here =
				machine === undefined
					? all
					: all.filter((workspace) => workspace.machine === machine);
			const owner = owningWorkspace(
				link.path,
				here.length === 0 ? all : here,
				(workspace) => isThisMachine(workspace.machine),
			);
			if (owner === undefined)
				throw new Refusal(
					`${link.path} を含む開いているワークスペースはありません。devhub:file リンクは、それを含むフォルダのワークスペースで開きます: ${all.map((workspace) => workspace.root).join(", ") || "開いているものなし"}。`,
				);
			const kind = await ports.pathKind(link.path, owner.machine);
			if (kind === "absent")
				throw new Refusal(`ファイル ${link.path} はありません。`);
			if (kind === "directory")
				throw new Refusal(
					`${link.path} はフォルダです。devhub:file リンクにはファイルを渡してください (フォルダのワークスペースは devhub:workspace/<w>)。`,
				);
			return link;
		}
	}
}

function noAgentOf(session: string): Refusal {
	return new Refusal(
		`セッション ${JSON.stringify(session)} を動かしているエージェントはいません。devhub:session リンクはそれを動かすエージェントを表示します。エージェントは devhub --tell agent list で見てください。`,
	);
}

async function makeLink(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "link" }>,
): Promise<TellAnswer> {
	const asked: DevhubLink = (() => {
		const target = command.target ?? "";
		switch (command.kind) {
			case "agent":
				return { kind: "agent", agent: target };
			case "workspace":
				return { kind: "workspace", workspace: target };
			case "task":
				return { kind: "task", id: typedTaskId(target) };
			case "escalation":
				return { kind: "escalation", id: typedEscalationId(target) };
			case "orchestrator":
				return { kind: "orchestrator" };
			case "session":
				if (!isSessionId(target)) throw noAgentOf(target);
				return { kind: "session", session: target };
			case "file":
				return {
					kind: "file",
					path: target,
					...(command.line === undefined ? {} : { line: command.line }),
					...(command.column === undefined ? {} : { column: command.column }),
				};
		}
	})();
	const link = formatDevhubLink(await linkTarget(ports, call, asked));
	return { message: link, data: { link } };
}
