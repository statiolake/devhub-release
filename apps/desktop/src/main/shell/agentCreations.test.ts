import { describe, expect, it } from "vitest";
import { AgentCreations } from "./agentCreations.js";

describe("AgentCreations", () => {
	it("gives each launching agent its own creation's context, however many starts are in flight (the sim's F5)", async () => {
		const agents = new Set<string>(["router"]);
		const creations = new AgentCreations(() => new Set(agents));
		/** What each agent's launch read, as the launch reads it: before it is in the model. */
		const launched = new Map<string, unknown>();
		const launch = async (id: string) => {
			await Promise.resolve();
			agents.add(id);
			launched.set(id, creations.of(id)?.context);
			// Already there: never another creation's.
			launched.set(`router while ${id}`, creations.of("router"));
		};
		await Promise.all([
			creations.run(() => launch("m2"), { role: "worker", task: 2 }),
			creations.run(() => launch("m3"), { role: "worker", task: 3 }),
			creations.run(() => launch("plain")),
		]);
		expect(launched.get("m2")).toEqual({ role: "worker", task: 2 });
		expect(launched.get("m3")).toEqual({ role: "worker", task: 3 });
		expect(launched.get("plain")).toBeUndefined();
		expect(launched.get("router while m2")).toBeUndefined();
		// Nothing running: no agent is any creation's.
		expect(creations.of("m4")).toBeUndefined();
	});

	it("goes on after a creation that failed", async () => {
		const creations = new AgentCreations(() => new Set());
		await expect(
			creations.run(() => Promise.reject(new Error("no"))),
		).rejects.toThrow("no");
		await expect(creations.run(() => Promise.resolve(1))).resolves.toBe(1);
	});
});
