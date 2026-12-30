import { kitMarks } from "./taskStore.testKit.js";
import { aTaskId } from "../../model/ids.testKit.js";
import { expect, it } from "vitest";
import { loopTurn } from "../../model/waiting.testKit.js";
import { CardHeads } from "./cardHeads.js";

it("goes by the read asked last, whichever ends first", async () => {
	const answers: ((head: string) => void)[] = [];
	const filled: string[] = [];
	const heads = new CardHeads({
		host: {
			branchHeads: () =>
				new Promise((done) => {
					answers.push((head) => done({ HEAD: head }));
				}),
			log: () => undefined,
		},
		store: {
			tasks: () => [],
			taskMark: kitMarks.taskMark,
			fillOwnHead: (_id, head) => {
				filled.push(head);
			},
		},
		cards: { taskPull: () => undefined, cardState: () => undefined },
		observe: () => undefined,
	});
	const id = aTaskId(1);
	heads.readHead(id);
	heads.readHead(id);
	answers[0]!("before");
	await loopTurn();
	expect(heads.reading(id)).toBe(true);
	expect(heads.own(id)).toBeNull();
	answers[1]!("after");
	await loopTurn();
	expect(heads.reading(id)).toBe(false);
	expect(heads.own(id)).toBe("after");
	expect(filled).toEqual(["after"]);
});
