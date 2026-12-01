/**
 * `@devhub/api` and its `std` modules as a part imports them: the module a
 * part's bundle marks external is answered with DevHub's own, through a
 * registry on the part's global. Pure: a `machine` or `toolchain` part's
 * process (`runner.ts`, by a load hook) and a `ui` part's Worker
 * (`extensionUiRunner/worker.ts`, by its bundle's rewritten imports) use it.
 */

/** Where the provided modules are on the part's global, by specifier. */
export const PROVIDED_REGISTRY = Symbol.for("devhub.api.modules");

/** Whether `specifier` names `@devhub/api` or one of its modules. */
export function isApiSpecifier(specifier: string): boolean {
  return specifier === "@devhub/api" || specifier.startsWith("@devhub/api/");
}

/** The refusal of an `@devhub/api` module this place does not provide. */
export function notProvided(
  specifier: string,
  provided: Readonly<Record<string, object>>,
): Error {
  return new Error(
    `${specifier} is not in this DevHub's @devhub/api: it provides ${Object.keys(provided).join(", ")}`,
  );
}

/** An ES module's text that re-exports a provided module's members. */
export function providedSource(
  specifier: string,
  provided: Readonly<Record<string, object>>,
): string {
  const module = provided[specifier];
  if (module === undefined) throw notProvided(specifier, provided);
  const names = Object.keys(module).filter((name) =>
    /^[A-Za-z_$][\w$]*$/u.test(name),
  );
  return [
    `const m = globalThis[Symbol.for(${JSON.stringify(PROVIDED_REGISTRY.description)})][${JSON.stringify(specifier)}];`,
    ...names.map((name) =>
      name === "default"
        ? ""
        : `export const ${name} = m[${JSON.stringify(name)}];`,
    ),
  ].join("\n");
}
