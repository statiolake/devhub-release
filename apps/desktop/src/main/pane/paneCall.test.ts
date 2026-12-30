import { expect, it } from "vitest";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { anAct } from "../questions/questions.testKit.js";
import { onMachine, type PaneCaller } from "./paneCall.js";

it("a host's person, taken for a program elsewhere, brings neither their act nor their terminal", () => {
	const there: PaneCaller = {
		actor: { kind: "person" },
		machine: machineOfHost("box"),
		selfTty: "/dev/pts/1",
		act: anAct(),
	};
	const taken = onMachine(there, THIS_MACHINE);
	expect(taken.actor.kind).toBe("external");
	expect(taken).not.toHaveProperty("act");
	expect(taken).not.toHaveProperty("selfTty");
	expect(onMachine(there, machineOfHost("box"))).toBe(there);
});
