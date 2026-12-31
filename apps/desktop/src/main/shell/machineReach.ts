/**
 * What a machine that does not answer is to the person, as notices. Whether it
 * answers is its runtime's alone to say (`Runtime.silence`): here is only when
 * that is told.
 */

import { RETRY_LABEL, SIGN_IN_AGAIN_LABEL } from "../../model/noticeWords.js";
import {
	type MachineId,
	machineIdOf,
	type OnMachine,
} from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { Clock } from "../../model/clock.js";
import { machineCalled } from "../../model/machineName.js";
import type { MachineSilence } from "../../model/machineSilence.js";
import { errorWire, failureLine } from "../../model/failure.js";
import {
	disposeRuntime,
	liveRuntimes,
	runtimeById,
	liveRuntime,
} from "../runtime/registry.js";
import { heldMachines, onMachineUnheld } from "../runtime/machineHolds.js";
import { onSshNotice, type SshNotice } from "../runtime/sshClient.js";
import { onTailscaleSignInChanged } from "../runtime/tailscaleCheck.js";
import type { DevhubCommands } from "./devhubCommands.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import { openOutside } from "./systemHandoff.js";
import { TailscaleSignInNotices } from "./tailscaleSignInNotice.js";
import {
	agentMachines,
	machineOf,
	workspaceMachines,
} from "./workspaceMachines.js";
import { isThisMachine } from "../../model/machineId.js";
import type { MachineRounds } from "./machineRounds.js";

export interface MachineReachPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly notices: Notices;
	readonly devhubCommands: Pick<DevhubCommands, "forget">;
	readonly wakeAgents: MachineRounds["wake"];
	readonly clock: Pick<Clock, "after">;
}

/**
 * How long what a machine is must have stood before the person is told, and
 * how long it must have been over before the notice goes. A half dead
 * connection answers one question in three: told at each, the notice would
 * come and go with every one.
 */
export const TROUBLE_STANDS_MS = 5_000;

const SSH_NOTICE_SUMMARIES: Readonly<Record<SshNotice["kind"], string>> = {
	client: "DevHub の ssh クライアントを使用できません。",
	sweep: "以前の DevHub が残した ssh の接続を終了できませんでした。",
	unsupportedOption:
		"ssh の設定に、DevHub の ssh が対応していないオプションがあります。",
};

function silenceOn(machine: MachineId): MachineSilence | undefined {
	return liveRuntime(machine)?.silence();
}

export function machineNoticeKey(machine: MachineId): string {
	return `machine:${machine}`;
}

/** `unread`: it answers, and how its Agents are cannot be read there. */
type MachineTrouble = "silent" | "unread";

export class MachineReach {
	readonly #ports: MachineReachPorts;
	/** What is told of each machine now. `pressed`: because they pressed, waiting for nothing. */
	readonly #told = new Map<
		MachineId,
		{ readonly trouble: MachineTrouble; readonly pressed: boolean }
	>();
	/**
	 * A machine whose trouble is not yet what is told: how to stop waiting for it
	 * to settle.
	 */
	readonly #settling = new Map<MachineId, () => void>();
	/** The machines whose last round over their Agents failed, and why. */
	readonly #unread = new Map<MachineId, string | undefined>();
	readonly #signIns = new TailscaleSignInNotices({
		holders: liveRuntimes,
		failed: (notices) => {
			this.#ports.notices.standing("tailscale-sign-in-failed", notices);
		},
		waiting: (notices) => {
			this.#ports.notices.board.conditions("tailscale-sign-in", notices);
		},
		again: (key) => {
			this.#ports.notices.board.again(key);
		},
		openExternal: (url) => openOutside(url, "the Tailscale sign-in notice"),
		// One notice a fact: the sign-in's says why the machine does not answer.
		standing: (machine) => {
			this.#tell(machine, undefined);
		},
		unreachable: (machine, failure) => {
			this.#pressFailed(machine, failure, SIGN_IN_AGAIN_LABEL);
		},
	});
	readonly #stopHearingSignIns = onTailscaleSignInChanged((machine) => {
		this.#signIns.reconcile();
		// The panes of its Agents say how the sign-in stands.
		this.#ports.wakeAgents(machine);
	});
	readonly #stopHearingHolds = onMachineUnheld(() => {
		this.releaseIdle();
	});
	readonly #stopHearingSsh = onSshNotice(({ kind, of = "", text }) => {
		this.#ports.notices.stands(`ssh:${kind}:${of}`, text, {
			kind: "ssh",
			summary: SSH_NOTICE_SUMMARIES[kind],
			detail: "リモートのマシンに接続できないことがあります。",
		});
	});

	constructor(ports: MachineReachPorts) {
		this.#ports = ports;
	}

	/** A round over `machine`'s Agents failed, `why` in DevHub's words. */
	failed(machine: MachineId, why: string | undefined): void {
		this.#unread.set(machine, why);
		this.moved(machine);
	}

	answered(machine: MachineId): void {
		if (this.#unread.delete(machine)) this.moved(machine);
	}

	/** What `machine` is may have moved: told once it has settled. */
	moved(machine: MachineId): void {
		const told = this.#told.get(machine);
		const trouble = this.#troubleOf(machine);
		if (trouble === told?.trouble) {
			this.#settled(machine);
			return;
		}
		// They are reading what came of their own press: the machine answering
		// is that, and the notice going is how they are told.
		if (trouble === undefined && told?.pressed === true) {
			this.#tell(machine, undefined);
			return;
		}
		if (this.#settling.has(machine)) return;
		this.#settling.set(
			machine,
			this.#ports.clock.after(TROUBLE_STANDS_MS, () => {
				this.#tell(machine, this.#troubleOf(machine));
			}),
		);
	}

	/**
	 * Of a machine with no Agent on it, nothing they did not ask for: its rows and
	 * panes say it.
	 */
	#troubleOf(machine: MachineId): MachineTrouble | undefined {
		if (this.#signIns.stands(machine)) return undefined;
		const followed = agentMachines(this.#ports.model()).has(machine);
		if (silenceOn(machine) !== undefined)
			return followed || this.#told.get(machine)?.pressed === true
				? "silent"
				: undefined;
		return followed && this.#unread.has(machine) ? "unread" : undefined;
	}

	#settled(machine: MachineId): void {
		this.#settling.get(machine)?.();
		this.#settling.delete(machine);
	}

	/** `undefined`: it is over. `pressed`: what the person's press failed on. */
	#tell(
		machine: MachineId,
		trouble: MachineTrouble | undefined,
		pressed?: string,
	): void {
		this.#settled(machine);
		if (trouble === this.#told.get(machine)?.trouble) return;
		if (trouble === undefined) {
			this.#told.delete(machine);
			this.#ports.notices.resolve(machineNoticeKey(machine));
			return;
		}
		this.#told.set(machine, { trouble, pressed: pressed !== undefined });
		const runtime = runtimeById(machine);
		const why = this.#unread.get(machine);
		this.#ports.notices.report({
			key: machineNoticeKey(machine),
			kind: "machine",
			...(trouble === "silent"
				? {
						summary: machineCalled(runtime.names, "から応答がありません。"),
						detail:
							"ネットワークと、マシンが起動していることを確認してください。",
					}
				: {
						summary: machineCalled(
							runtime.names,
							"のエージェントの状態を読み取れません。",
						),
						detail: `${why ?? ""}DevHub は自動で読み取りを続けます。`,
					}),
			technical:
				pressed ??
				(trouble === "silent" ? runtime.reading().lastFailure : undefined) ??
				why ??
				`${machine}: ${trouble}`,
		});
	}

	#pressFailed(machine: MachineId, failure: unknown, doing: string): void {
		this.#tell(machine, "silent", failureLine(errorWire(failure, doing)));
	}

	/**
	 * The person asked for something on a machine that does not answer: it is
	 * reached for them, which may ask them for a password or a sign-in
	 * (`Runtime.reach`). False: it was not reached, and its notice says so.
	 */
	async reach(machine: MachineId): Promise<boolean> {
		const runtime = runtimeById(machine);
		if (runtime.silence() === undefined) return true;
		try {
			await runtime.reach();
			return true;
		} catch (failure: unknown) {
			this.#pressFailed(machine, failure, RETRY_LABEL);
			return false;
		}
	}

	silenceOf(workspaceId: WorkspaceId): {
		readonly silence?: MachineSilence;
	} {
		const machine = machineOf(this.#ports.model(), workspaceId);
		const silence = machine === undefined ? undefined : silenceOn(machine);
		return silence === undefined ? {} : { silence };
	}

	wentTo(location: OnMachine): void {
		this.#signIns.again(machineIdOf(location));
	}

	/**
	 * Let go of each machine with no Workspace on it that nobody holds otherwise
	 * (`machineHolds.ts`): an idle one is an ssh master held open for nothing. The
	 * sessions there go on, and are found by their markers when a Workspace is
	 * opened there again.
	 */
	releaseIdle(): void {
		const live = new Set([
			...workspaceMachines(this.#ports.model()),
			...heldMachines(),
		]);
		for (const runtime of liveRuntimes()) {
			if (isThisMachine(runtime.id) || live.has(runtime.id)) continue;
			this.#ports.services.terminals.runtimes.forget(runtime.id);
			this.#unread.delete(runtime.id);
			this.#tell(runtime.id, undefined);
			this.#ports.devhubCommands.forget(runtime.id);
			// What fails here is not swallowed: DevHub may still have a connection and
			// sessions there.
			void disposeRuntime(runtime.id);
		}
		for (const machine of new Set([
			...this.#told.keys(),
			...this.#unread.keys(),
		]))
			this.moved(machine);
	}

	stop(): void {
		for (const over of this.#settling.values()) over();
		this.#settling.clear();
		this.#stopHearingSignIns();
		this.#stopHearingSsh();
		this.#stopHearingHolds();
	}
}
