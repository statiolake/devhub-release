import { expect, it } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import type { Questions } from "../questions/questions.js";
import { anAct } from "../questions/questions.testKit.js";
import { PaneQuestions } from "./paneQuestions.js";
import { agent, person } from "./paneService.testKit.js";

it("takes the person's act for what the person asked, never for what an Agent did", () => {
	const act = anAct();
	const questions = new PaneQuestions(
		fakeOf<Questions>("Questions", { act: () => act }),
	);
	expect(questions.of(person).act).toBe(act);
	expect(questions.of(agent)).toBe(agent);
});
