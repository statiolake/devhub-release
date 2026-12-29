/**
 * What DevHub sets for an Agent, handed on to the commands its Codex runs.
 *
 * Codex builds those commands' environment by the person's
 * `shell_environment_policy`: with `inherit = "core"` only a few basic
 * variables are left, and a `devhub` or an `ssh` the Agent runs would not
 * know which Agent it is. So each variable of DevHub's is said to Codex once
 * more, as a `set` of that policy (`-c`), which Codex merges with the
 * person's own; what else is inherited stays theirs to say.
 *
 * Their values are known only where Codex starts (the terminal adds
 * `DEVHUB_ORIGIN`), so a few lines of `sh` there read them and become Codex.
 * They go after all of its arguments: a profile's command may be a wrapper
 * (`npx codex`, `sh -c …`) whose own arguments come first.
 */

import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { machineScript } from "../../../runtime/machineScript.js";
import {
	AGENT_SSH_VARIABLES,
	ASKPASS_FORCED,
} from "../../../secrets/ssh/agentVariables.js";

/** `$1`: Codex; the rest: its arguments. The ssh variables only where they are DevHub's (`SshSecrets.agentEnvironment`). */
export const COMMAND_ENVIRONMENT_SCRIPT = `cli=$1; shift
names=$(env | sed -n 's/^\\(DEVHUB_[A-Z0-9_]*\\)=.*/\\1/p')
[ "\${SSH_ASKPASS_REQUIRE-}" = ${ASKPASS_FORCED} ] && names="$names ${AGENT_SSH_VARIABLES.join(" ")}"
for name in $names; do
  eval "[ \\"\\\${$name+set}\\" = set ]" || continue
  value=$(eval "printf '%s' \\"\\$$name\\"" | sed 's/["\\\\]/\\\\&/g')
  set -- "$@" -c "shell_environment_policy.set.$name=\\"$value\\""
done
exec "$cli" "$@"`;

/** `cli`, a Codex, telling its commands what DevHub set for it. */
export function withCommandEnvironment(
	cli: AgentSessionCommand,
): AgentSessionCommand {
	const [file, ...args] = machineScript(
		COMMAND_ENVIRONMENT_SCRIPT,
		[cli.file, ...cli.args],
		"devhub-codex",
	);
	return { ...cli, file: file!, args };
}
