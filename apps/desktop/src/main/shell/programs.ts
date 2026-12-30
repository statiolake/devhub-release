/**
 * The programs DevHub starts by name, and why one could not be found.
 *
 * When the login shell did not answer in time, the PATH searched is the short
 * one DevHub was started with. That happens on some launches and not others, so
 * an Agent is "unavailable" today and fine tomorrow: the cause is said here,
 * once, in the same breath as the failed lookup.
 */

import type { MissingProgram } from "../../model/configuredProgram.js";
import {
	agentCliRemedy,
	executableMissing,
} from "../../model/runtimeMissing.js";
import type { Config } from "../../model/config.js";
import { errorWireAt, NamedFailure, withReason } from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import { localRuntime } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { GitCommand, GitTrust } from "./git.js";
import {
	childEnvironmentMade,
	establishedLoginEnvironment,
	loginEnvironmentSaid,
} from "./loginEnvironment.js";

function programMissing(resolved: MissingProgram): Reason {
	const login = establishedLoginEnvironment();
	return executableMissing(
		resolved,
		login?.kind === "failed" ? loginEnvironmentSaid(login) : undefined,
	);
}

export function agentProgramMissing(resolved: MissingProgram): Reason {
	const { message, shown } = programMissing(resolved);
	const remedy = agentCliRemedy(resolved.configured);
	return {
		message: `${message} ${remedy.message}, then try again.`,
		shown: `${shown}${remedy.shown}から、もう一度試してください。`,
	};
}

export async function findGit(
	config: Pick<Config, "runtimes">,
	runtime: Runtime,
) {
	return runtime.resolveProgram(
		config.runtimes.git,
		(await childEnvironmentMade())["PATH"] ?? "",
	);
}

export async function resolveGit(
	config: Pick<Config, "runtimes">,
	runtime: Runtime = localRuntime(),
	trust?: (runtime: Runtime) => GitTrust,
): Promise<GitCommand> {
	const git = await findGit(config, runtime);
	if (git.kind === "unavailable") {
		throw new NamedFailure(
			withReason(errorWireAt("workspace_unavailable"), programMissing(git)),
		);
	}
	return {
		runtime,
		git: git.value,
		...(trust === undefined ? {} : { trust: trust(runtime) }),
		// No environment: git runs in its machine's own (`GitCommand.runtime`).
	};
}
