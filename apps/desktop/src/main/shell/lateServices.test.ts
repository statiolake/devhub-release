import { describe, expect, it } from "vitest";
import { InvariantViolation } from "../../model/invariant.js";
import { LateServices, type StartedServices } from "./lateServices.js";
import { unasked } from "../../model/fake.testKit.js";

/** Each service as something of its own, by its name. */
const whole = (): StartedServices => ({
	terminals: unasked("terminals"),
	ptyHost: unasked("ptyHost"),
	agents: unasked("agents"),
	billing: unasked("billing"),
	engine: unasked("engine"),
	orchestrator: unasked("orchestrator"),
	tasks: unasked("tasks"),
	groups: unasked("groups"),
	tokenUsage: unasked("tokenUsage"),
	voice: unasked("voice"),
	sweeper: unasked("sweeper"),
});
const NAMES = Object.keys(whole()) as (keyof StartedServices)[];

describe("DevHub's services once they are made", () => {
	it("are had by name, each the one that was made", () => {
		const services = new LateServices();
		const made = whole();
		services.make(made);
		for (const name of NAMES) expect(services[name]).toBe(made[name]);
	});

	it("asked for before that is a defect of the controller's", () => {
		const services = new LateServices();
		for (const name of NAMES)
			expect(() => services[name]).toThrow(InvariantViolation);
	});

	it("are made once", () => {
		const services = new LateServices();
		services.make(whole());
		expect(() => {
			services.make(whole());
		}).toThrow(InvariantViolation);
	});
});
