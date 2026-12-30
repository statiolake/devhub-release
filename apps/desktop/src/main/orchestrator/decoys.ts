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
	readonly host: Pick<OrchestratorServicePorts, "log">;
}

export class Decoys {
	constructor(private readonly ports: DecoysPorts) {}

	/**
	 * Logged as `decoy <name>` and counted by the role that chose it. Nothing is
	 * carried out: its answer is what the caller refuses with.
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

	get counts(): DecoyCounts {
		return this.#decoys;
	}

	#decoys: DecoyCounts = {};
}
