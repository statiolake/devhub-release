/** The ex commands the settings' descriptions name are ones the Editor has. */

import { expect, it } from "vitest";
import { configKeyReferences } from "../../model/configReference";
import { builtinRegistry } from "./builtins";

it("names no ex command the Editor does not have", () => {
  const registry = builtinRegistry("mac");
  const said = configKeyReferences().flatMap(({ means }) =>
    [...means.matchAll(/`:([a-z]+)/gu)].map((one) => one[1]!),
  );
  expect(new Set(said).size).toBeGreaterThan(2);
  expect(said.filter((one) => registry.ex(one) === undefined)).toEqual([]);
});
