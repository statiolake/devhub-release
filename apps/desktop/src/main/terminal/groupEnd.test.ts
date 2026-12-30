import { expect, it } from "vitest";
import { killGroup, TIMES } from "./groupEnd.js";

/** Every wait passed at once; `answers`: what each signal in turn throws. */
function killed(...answers: readonly (string | undefined)[]) {
	const signalled: number[] = [];
	const refused: unknown[] = [];
	killGroup(42, {
		kill: (pid) => {
			const code = answers[signalled.length];
			signalled.push(pid);
			if (code !== undefined) throw Object.assign(new Error(code), { code });
		},
		later: (act) => {
			act();
		},
		refused: (error) => {
			refused.push(error);
		},
	});
	return { signalled, refused: refused.length };
}

it("signals a program's group again until nothing of it is left", () => {
	expect(killed(undefined, undefined, "ESRCH")).toEqual({
		signalled: [-42, -42, -42],
		refused: 0,
	});
});

it("says a first signal was refused, but not for a group already gone, nor a later one", () => {
	expect(killed("EPERM", "ESRCH").refused).toBe(1);
	expect(killed("ESRCH")).toEqual({ signalled: [-42], refused: 0 });
	expect(killed(undefined, "EPERM", "ESRCH").refused).toBe(0);
});

it("stops signalling what no signal ends", () => {
	expect(killed().signalled).toHaveLength(TIMES);
});
