/**
 * What DevHub knows of its own running: how it performs, where the keys went.
 */

import type { VerbTable } from "../call.js";
import type { TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "perfReport" | "keyTrace" | "cpuProfile">;

export function debugVerbs(
	ports: Ports,
): VerbTable<"perf" | "debug-keys" | "debug-cpu-profile"> {
	return {
		perf: async () => {
			const text = await ports.perfReport();
			return { message: text, data: { report: text } };
		},
		"debug-keys": async () => {
			const text = await ports.keyTrace();
			return { message: text, data: { trace: text } };
		},
		"debug-cpu-profile": async (command) => {
			const { path, samples } = await ports.cpuProfile(command.seconds);
			return {
				message: `main プロセスの CPU プロファイル (${String(command.seconds)} 秒、${String(samples)} サンプル): ${path}`,
				data: { path, seconds: command.seconds, samples },
			};
		},
	};
}
