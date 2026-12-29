/** What a test of the secrets resolves them with: a store in memory, and no `op`. */

import { type DevhubRef } from "../../model/secretRef.js";
import { SecretResolver } from "./resolver.js";
import { type OpRunResult, OpSource } from "./sources/op.js";

type ResolverPorts = ConstructorParameters<typeof SecretResolver>[0];

/** No `op` here: 1Password is refused as missing, never run. */
export const NO_OP = new OpSource({
	program: () =>
		Promise.resolve({
			kind: "unavailable",
			configured: "op",
			lookup: { kind: "path", directories: [] },
		}),
});

/** An `op` that is there: each run answers `answer`, its arguments put in `calls`. */
export const opAnswering = (
	answer: (args: readonly string[]) => OpRunResult | Promise<OpRunResult>,
	calls: string[][] = [],
): OpSource =>
	new OpSource({
		program: () => Promise.resolve({ kind: "absolute_path", value: OP }),
		run: (program, args) => {
			if (program !== OP) throw new Error(`run by another program: ${program}`);
			calls.push([...args]);
			return Promise.resolve(answer(args));
		},
	});

const OP = "/opt/op/bin/op";

/** DevHub's own file of secrets, holding `values` by their references as they are now. */
export const storeOf = (
	values: Readonly<Record<string, string | undefined>>,
): ResolverPorts["store"] => ({
	label: "file",
	get: (ref: DevhubRef) => Promise.resolve(values[ref.uri]),
	whyAbsent: () => Promise.resolve(undefined),
	has: (ref: DevhubRef) => Promise.resolve(values[ref.uri] !== undefined),
});

/** A resolver that has no `op` and remembers nothing, but for what is `given`. */
export const resolverWith = (
	given: Pick<ResolverPorts, "store"> & Partial<ResolverPorts>,
): SecretResolver =>
	new SecretResolver({
		op: NO_OP,
		rememberUntilQuit: () => [],
		...given,
	});
