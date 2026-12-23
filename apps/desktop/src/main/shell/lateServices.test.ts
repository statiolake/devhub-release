import { describe, expect, it } from "vitest";
import { InvariantViolation } from "../../model/invariant.js";
import { LateServices, type StartedServices } from "./lateServices.js";

const NAMES = [
	"terminals",
	"ptyHost",
	"agents",
	"billing",
	"engine",
	"orchestrator",
	"tasks",
	"groups",
	"tokenUsage",
	"voice",
	"sweeper",
] as const satisfies readonly (keyof StartedServices)[];

/** Each service as something of its own, by its name. */
const whole = () =>
	Object.fromEntries(NAMES.map((name) => [name, { name }])) as unknown as {
		readonly [Name in keyof StartedServices]: StartedServices[Name] & {
			readonly name: Name;
		};
	};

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
