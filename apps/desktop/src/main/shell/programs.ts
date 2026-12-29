/**
 * The programs DevHub starts by name: found in the one environment it has
 * (`loginEnvironment.ts`), and why one could not be.
 *
 * Two facts decide the why, and they are learned in different places. One is
 * that the lookup failed. The other is that the PATH it searched is the short
 * one DevHub was started with, because the login shell did not answer in time
 * — a profile slower than `LOGIN_ENVIRONMENT_TIMEOUT_MS` is slow rather than
 * broken, so this happens on some launches and not others.
 *
 * Kept apart they are two small mysteries: an Agent that is "unavailable"
 * today and fine tomorrow, and a sentence about the environment in a Settings
 * window nobody had a reason to open. The second fact is the cause of the
 * first, so it is said in the same breath — and said here, once, rather than
 * at each place that reports a lookup.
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

/** Why an executable could not be found, in terms that name the cause. */
function programMissing(resolved: MissingProgram): Reason {
	const login = establishedLoginEnvironment();
	return executableMissing(
		resolved,
		login?.kind === "failed" ? loginEnvironmentSaid(login) : undefined,
	);
}

/** The same of a profile's command, with what the person can do about it. */
export function agentProgramMissing(resolved: MissingProgram): Reason {
	const { message, shown } = programMissing(resolved);
	const remedy = agentCliRemedy(resolved.configured);
	return {
		message: `${message} ${remedy.message}, then try again.`,
		shown: `${shown}${remedy.shown}から、もう一度試してください。`,
	};
}

/** The lookup of `git` on `runtime`: with the environment terminals and Agents get. */
export async function findGit(
	config: Pick<Config, "runtimes">,
	runtime: Runtime,
) {
	return runtime.resolveProgram(
		config.runtimes.git,
		(await childEnvironmentMade())["PATH"] ?? "",
	);
}

/**
 * The `git` DevHub resolved on `runtime` (this machine where none is named),
 * not whatever a `git` on some PATH turns out to be.
 *
 * The same lookup every runtime goes through, in the same environment the
 * terminals and Agents get, so a clone can only fail for reasons the person
 * can see — and "there is no git here" is one of them, said plainly.
 *
 * `trust`: what the person trusts there; a git given none runs no program a
 * repository names (`GitCommand.trust`).
 */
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
		// No environment: git runs in its machine's own
		// (`runtime.environment()`, see `GitCommand.runtime`). A host
		// resolves git to an absolute path too, so the shape of the
		// resolution says nothing about which machine's HOME to use.
	};
}
