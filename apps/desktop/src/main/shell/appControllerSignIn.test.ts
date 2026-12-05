/**
 * What `AppController` itself does to bring a Tailscale sign-in notice back
 * when the person goes to its machine. Its methods are called on an object
 * holding only what they read: the whole controller needs Electron.
 */

import { describe, expect, it, vi } from "vitest";
import type { NavigationContext } from "../../model/domain.js";
import { AppController } from "./appController.js";

interface Place {
	readonly id: string;
	readonly location: { readonly kind: string; readonly host?: string };
}

const SSH: Place = { id: "ws-ssh", location: { kind: "ssh", host: "devbox" } };
const LOCAL: Place = { id: "ws-local", location: { kind: "local" } };
const AGENTS: Record<string, Place> = {
	"agent-ssh": SSH,
	"agent-local": LOCAL,
};

/** A controller whose selection is `context`, and what it brought back. */
function selected() {
	const model = {
		selection: { context: { kind: "orchestrator" } as NavigationContext },
		workspace: (id: string) => [SSH, LOCAL].find((each) => each.id === id),
		workspaceForAgent: (id: string) => AGENTS[id],
	};
	const again = vi.fn();
	const app = Object.assign(Object.create(AppController.prototype), {
		coordinator: { model },
		tailscaleSignIns: { again },
	}) as { arrivedAtWorkspace(): void };
	const select = (context: NavigationContext) => {
		model.selection.context = context;
		app.arrivedAtWorkspace();
	};
	return { select, again };
}

describe("going to a machine whose sign-in stands", () => {
	it("is going to its Workspace, chosen by the Workspace or by one of its Agents", () => {
		const { select, again } = selected();
		select({ kind: "agent", agentId: "agent-ssh" as never });
		expect(again).toHaveBeenLastCalledWith("ssh:devbox");
		select({ kind: "workspace", workspaceId: "ws-local" as never });
		select({ kind: "agent", agentId: "agent-local" as never });
		expect(again).toHaveBeenCalledTimes(1);
		// From the Agent to its own Workspace is a move, and a going there.
		select({ kind: "workspace", workspaceId: "ws-ssh" as never });
		expect(again).toHaveBeenCalledTimes(2);
	});

	it("is a move, not every projection that says the same selection", () => {
		const { select, again } = selected();
		select({ kind: "agent", agentId: "agent-ssh" as never });
		select({ kind: "agent", agentId: "agent-ssh" as never });
		expect(again).toHaveBeenCalledTimes(1);
		select({ kind: "orchestrator" });
		expect(again).toHaveBeenCalledTimes(1);
	});
});

describe("a button pressed on a notice", () => {
	function pressing(retry: "started" | "running" | "none") {
		const order: string[] = [];
		const started = vi.fn(() => order.push("action started"));
		const sent: unknown[] = [];
		const action = vi.fn();
		const app = Object.assign(Object.create(AppController.prototype), {
			noticeRetries: {
				retry: (_identity: string, token: string) => {
					order.push("retry");
					return token === "7" ? retry : "none";
				},
			},
			tailscaleSignIns: { action },
			personStartedAction: started,
			send: (...args: unknown[]) => sent.push(args),
		}) as {
			tryAgainPressed(identity: unknown, token: unknown): void;
			conditionPressed(source: string, action: string): void;
		};
		return { app, started, sent, action, order };
	}

	it("is the person's next action, told before Try Again asks a request again", () => {
		const { app, sent, order } = pressing("started");
		app.tryAgainPressed("app\u0000workspace_unavailable", "7");
		// Before: the retry's own failure must not be retired with the old one.
		expect(order).toEqual(["action started", "retry"]);
		expect(sent).toEqual([]);
	});

	it("asks nothing more while that retry is being asked", () => {
		const { app, sent, started } = pressing("running");
		app.tryAgainPressed("app\u0000workspace_unavailable", "7");
		// The press is still the person's next action.
		expect(started).toHaveBeenCalledTimes(1);
		expect(sent).toEqual([]);
	});

	it("starts the projection over for a notice with no request behind it", () => {
		const { app, sent, started } = pressing("none");
		app.tryAgainPressed("app\u0000persistence_degraded", undefined);
		expect(started).toHaveBeenCalledTimes(1);
		expect(sent).toHaveLength(1);
	});

	it("is the person's next action on Sign In Again, and not on the others", () => {
		const { app, started, action } = pressing("none");
		const source = "tailscale-sign-in-waiting:ssh:devbox";
		app.conditionPressed(source, "open");
		app.conditionPressed(source, "cancel");
		expect(started).not.toHaveBeenCalled();
		app.conditionPressed("tailscale-sign-in-failed:ssh:devbox", "retry");
		expect(started).toHaveBeenCalledTimes(1);
		expect(action).toHaveBeenCalledTimes(3);
	});
});
