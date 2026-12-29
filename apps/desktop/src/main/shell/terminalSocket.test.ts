/** Which machines a change of the socket leaves on the one before (`terminalSocket.ts`). */

import { describe, expect, it } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { freshState } from "../../model/stateRecord.js";
import type { AppModel } from "../../model/appModel.js";
import type { LateServices } from "./lateServices.js";
import type { SavedState } from "./savedState.js";
import { TerminalSocket } from "./terminalSocket.js";

describe("the terminal socket", () => {
	it("keeps with a change the machines that were not asked, until the socket is gone back to", async () => {
		const host = machineOfHost("test-host");
		const state = freshState();
		state.session_machines = [THIS_MACHINE, host];
		const ended: string[] = [];
		const socket = new TerminalSocket({
			config: () => {
				throw new Error("not asked for");
			},
			freshState: false,
			model: () => fakeOf<AppModel>("AppModel", { workspaces: [] }),
			saved: () =>
				fakeOf<Pick<SavedState, "change" | "current" | "write">>("SavedState", {
					current: state,
					change: ((key: "tmux", next: (was: unknown) => never) => {
						state[key] = next(state[key]);
					}) as SavedState["change"],
					write: () => Promise.resolve(),
				}),
			services: fakeOf<LateServices>("LateServices", {
				terminals: {
					service: { surfaces: { detachAll: () => undefined } },
					runtimes: {
						setEffectiveSocket: () => Promise.resolve(),
						for: () =>
							Promise.resolve({
								owned: {
									beginTransition: async () => () => undefined,
									transitionEndOwn: async (name: string) => {
										ended.push(name);
									},
								},
							}),
					},
				},
			}),
		});
		await socket.change("second");
		expect(state.tmux.left).toEqual([{ machine: host, socket_name: "devhub" }]);
		await socket.change("third");
		expect(state.tmux.left).toHaveLength(2);
		await socket.change("devhub");
		expect(state.tmux).toEqual({
			effective_socket_name: "devhub",
			left: [
				{ machine: host, socket_name: "second" },
				{ machine: host, socket_name: "third" },
			],
		});
		expect(ended).toEqual(["devhub", "second", "third"]);
	});
});
