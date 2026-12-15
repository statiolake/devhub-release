/**
 * What `AppController.openFolder` records of the Workspace it makes: what
 * it starts with is the request's (`TreeLayout.opened`, `TreeLayout.empty`).
 * Its methods are called on an object holding only what they read: the
 * whole controller needs Electron.
 */

import { describe, expect, it } from "vitest";
import { requestedLocation } from "../../model/intents.js";
import { AppController } from "./appController.js";

/** A controller whose open adds one Workspace, and what the tree was told. */
function opening() {
	const told: string[] = [];
	const workspaces = [{ id: "scratch" }];
	const controller = Object.assign(
		Object.create(AppController.prototype) as object,
		{
			keyboardInSidebar: true,
			personWentTo: () => undefined,
			coordinator: { model: { workspaces } },
			dispatchAwaiting: (intent: { readonly type: string }) => {
				if (intent.type === "open_folder")
					workspaces.push({ id: `w${String(workspaces.length)}` });
				return Promise.resolve({ kind: "done" });
			},
			outcomeOf: (outcome: unknown) => outcome,
			terminalLayout: () => ({
				opened: (id: string) => told.push(`opened ${id}`),
				empty: (id: string) => told.push(`empty ${id}`),
			}),
		},
	) as unknown as {
		openFolder(
			location: ReturnType<typeof requestedLocation>,
			withAgent?: undefined,
			placement?: "automatic",
			opening?: "explicit" | "for-agent",
		): Promise<unknown>;
	};
	return { controller, told, workspaces };
}

const FOLDER = requestedLocation({ kind: "local", path: "/work/alpha" });

describe("a folder opened: what its Workspace starts with is recorded as the open is accepted", () => {
	it("opened for itself (the Sidebar's open, `devhub <dir>`): it starts with its terminal", async () => {
		const { controller, told } = opening();
		await controller.openFolder(FOLDER);
		expect(told).toEqual(["opened w1"]);
	});

	it("opened for an Agent: it holds nothing until the Agent is put in it", async () => {
		const { controller, told } = opening();
		await controller.openFolder(FOLDER, undefined, "automatic", "for-agent");
		expect(told).toEqual(["empty w1"]);
	});

	it("a folder that was open already: nothing is recorded", async () => {
		const { controller, told, workspaces } = opening();
		workspaces.push({ id: "w1" });
		const fake = controller as unknown as {
			dispatchAwaiting: () => Promise<unknown>;
		};
		fake.dispatchAwaiting = () => Promise.resolve({ kind: "done" });
		await controller.openFolder(FOLDER);
		expect(told).toEqual([]);
	});
});
