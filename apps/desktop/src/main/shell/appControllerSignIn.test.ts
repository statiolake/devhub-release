/**
 * What `AppController` itself does to bring a Tailscale sign-in notice back
 * when the person goes to its machine, and to offer an open again. Its methods are called on an object
 * holding only what they read: the whole controller needs Electron.
 */

import { describe, expect, it, vi } from "vitest";
import type { NavigationContext } from "../../model/domain.js";
import { errorWireAt, NamedFailure } from "../../model/wire.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import { AppController } from "./appController.js";
import { NoticeBoard } from "./noticeBoard.js";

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

/**
 * 再試行 on an open from the picker: hung on the notice main drew its failure
 * as, and asking the same request again.
 */
describe("an open the person asked for, that failed", () => {
	function asking() {
		const board = new NoticeBoard({
			changed: () => undefined,
			journal: new NoticeJournal({ write: () => undefined }),
			copy: () => undefined,
		});
		const app = Object.assign(Object.create(AppController.prototype), {
			board,
			saidAs: new WeakMap<object, number>(),
		}) as {
			report(notice: { summary: string }): number;
			askedAgain<T>(request: () => Promise<T>): Promise<T>;
			saidAs: WeakMap<object, number>;
		};
		/** A request whose refusal main draws, as `accept` does. */
		const drawnRefusal = () => {
			const refusal = new NamedFailure({
				...errorWireAt("workspace_unavailable"),
				reported: true,
			});
			app.saidAs.set(refusal, app.report({ summary: refusal.wire.summary }));
			return refusal;
		};
		return { app, board, drawnRefusal };
	}

	it("offers 再試行 on the notice its failure was drawn as, which asks it again", async () => {
		const { app, board, drawnRefusal } = asking();
		const request = vi.fn((): Promise<void> => Promise.reject(drawnRefusal()));
		await expect(app.askedAgain(request)).rejects.toBeInstanceOf(NamedFailure);
		const [toast] = board.toasts();
		expect(toast?.actions).toEqual(["再試行"]);
		request.mockImplementation(() => Promise.resolve());
		board.act(toast?.id ?? -1, 0);
		expect(request).toHaveBeenCalledTimes(2);
		// The notice it was on went with the press.
		expect(board.toasts()).toEqual([]);
	});

	it("draws a retry's failure like the first, with a 再試行 of its own", async () => {
		const { app, board, drawnRefusal } = asking();
		const request = vi.fn(() => Promise.reject(drawnRefusal()));
		await expect(app.askedAgain(request)).rejects.toBeInstanceOf(NamedFailure);
		board.act(board.toasts()[0]?.id ?? -1, 0);
		await vi.waitFor(() => {
			expect(board.toasts().map((toast) => toast.actions)).toEqual([
				["再試行"],
			]);
		});
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("says a retry's failure nothing drew, so it never fails in silence", async () => {
		const { app, board, drawnRefusal } = asking();
		const request = vi.fn(() => Promise.reject(drawnRefusal()));
		await expect(app.askedAgain(request)).rejects.toBeInstanceOf(NamedFailure);
		request.mockImplementation(() =>
			Promise.reject(new Error("the host is gone")),
		);
		board.act(board.toasts()[0]?.id ?? -1, 0);
		await vi.waitFor(() => {
			// The cause is the program's own words: copied, not drawn.
			expect(
				board.toasts().map((toast) => [toast.summary, toast.actions]),
			).toEqual([["開く操作の再試行に失敗しました。", ["詳細をコピー"]]]);
		});
	});

	it("offers nothing for a failure main did not draw: that is the page's to say", async () => {
		const { app, board } = asking();
		await expect(
			app.askedAgain(() => Promise.reject(new Error("refused"))),
		).rejects.toThrow("refused");
		expect(board.history()).toEqual([]);
	});
});
