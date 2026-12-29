import type { OrchestratorLoop } from "./orchestratorLoop.js";
import {
	countDecoy,
	decoyAnswer,
	decoyKey,
	type DecoyCounts,
} from "../../model/decoys.js";
import type { DecoyName } from "../../model/ruleCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

export interface DecoysPorts extends Pick<OrchestratorLoop, "publish"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log">;
}

/** The named wrong turns chosen, counted (`model/decoys.ts`). */
export class Decoys {
	constructor(private readonly ports: DecoysPorts) {}

	/**
	 * A named wrong turn chosen (`model/decoys.ts`): logged as `decoy
	 * <name>` and counted by the role that chose it — repeated choices are a
	 * sign the instructions need work. Nothing is carried out: its answer is
	 * what the caller refuses with.
	 */
	chosen(
		name: DecoyName,
		role: string,
		values: Readonly<Record<string, string>> = {},
	): string {
		this.#decoys = countDecoy(this.#decoys, name, role);
		this.ports.host.log(
			`[decoy] decoy ${name} by ${role} (${String(this.#decoys[decoyKey(name, role)] ?? 0)} so far)`,
		);
		this.ports.publish();
		return decoyAnswer(name, values);
	}

	/** How often each decoy was chosen, by role (`chosen`). */
	get counts(): DecoyCounts {
		return this.#decoys;
	}

	#decoys: DecoyCounts = {};
}
