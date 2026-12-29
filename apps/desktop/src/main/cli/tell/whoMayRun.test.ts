import { hushed } from "../../../model/console.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VERB_CARDS, type CardedVerb } from "../../../model/verbCards.js";
import { resetLifecycleForTests, shutdown } from "../../shell/lifecycle.js";
import { callerDecides } from "./mayRun.js";
import { ORCHESTRATOR } from "./service.testKit.js";
import {
	answered,
	byCaller,
	CALLED_LINES,
	CALLERS,
	commandOf,
	MEMBER,
	TARGET,
} from "./whoMayRun.testKit.js";

afterEach(() => {
	resetLifecycleForTests();
	vi.restoreAllMocks();
});

/**
 * What every kind of caller is answered to every verb, word for word
 * (`pins/callers.txt`). A change is meant, and seen in the diff of that file
 * (`vitest -u` writes it anew).
 */
describe("who may run what", () => {
	it("is as pinned", async () => {
		const said: string[] = ["# だれが何を実行できるか"];
		for (const line of CALLED_LINES)
			said.push(await byCaller(line, commandOf(line)));
		said.push("# 許可があるとき");
		for (const line of CALLED_LINES.filter((one) => /^agent ask/u.test(one)))
			said.push(
				await byCaller(line, commandOf(line), CALLERS, {
					grants: ["ask_agents"],
				}),
			);
		said.push("# マスターがそのエージェントと直接会話しているとき");
		const { leader, member } = CALLERS;
		const theirs = [
			...CALLED_LINES.filter((one) => one.includes(TARGET)).map((one) =>
				one.replace(TARGET, MEMBER),
			),
			...CALLED_LINES.filter((one) => one.startsWith("escalation")),
			`agent send ${ORCHESTRATOR} --text hello`,
			`agent resume ${MEMBER}`,
		];
		for (const line of theirs)
			said.push(
				await byCaller(
					line,
					commandOf(line),
					{ leader, member },
					{ directTalk: true },
				),
			);
		said.push(
			"# 実行したプロセスが確かめられるもの",
			CALLED_LINES.filter((line) => callerDecides(commandOf(line))).join("\n"),
		);
		await expect(`${said.join("\n\n")}\n`).toMatchFileSnapshot(
			"./pins/callers.txt",
		);
	}, 60_000);

	it("while DevHub quits, is only to read", async () => {
		hushed("log");
		// DevHub held in its shutdown's first step (`shell/lifecycle.ts`).
		void shutdown(
			{
				stopping: [{ name: "held", run: () => new Promise(() => undefined) }],
				stopped: [],
			},
			{
				deadlineMs: 60_000,
				clock: { after: () => () => undefined },
			},
		);
		const runs: string[] = [];
		for (const line of CALLED_LINES)
			if (!(await answered(commandOf(line), undefined)).includes("終了中"))
				runs.push(line);
		await expect(`${runs.join("\n")}\n`).toMatchFileSnapshot(
			"./pins/whileQuitting.txt",
		);
	}, 60_000);

	it("is asked of every verb", () => {
		const reached = new Set(CALLED_LINES.map((line) => commandOf(line).verb));
		expect(
			(Object.keys(VERB_CARDS) as CardedVerb[]).filter(
				(verb) => verb !== "help" && !reached.has(verb),
			),
		).toEqual([]);
	});
});
