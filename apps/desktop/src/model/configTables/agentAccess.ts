/**
 * `agent_access`: the grants a holder starts with (`model/grants.ts`; read
 * as `GrantStore`'s `defaults` and by `defaultGrants`), one key for every
 * table that has one: a list of the grants' names, kept in their order, each
 * once.
 *
 * Each is a permission, closed to no grants: the default is for a file
 * without the key (`docs/decisions/layout.md`, record 2, "A default that
 * cannot be read gives nothing").
 */

import { grantLabel, grantsOf, type Grant } from "../grants.js";
import { type ValueRefusal, type SettingFields } from "./declare.js";

/** What every one says, to an Agent, of a value DevHub cannot read. */
const UNREADABLE =
  "キーがあるのに読み取れない値（配列でない、ここにない名前がある）のあいだは、既定を使わず、何も許可しない（何も許可しないなら []、既定に戻すならキーを消す）。";

/** An `agent_access`, whose names are `names`. */
export function agentAccess<const G extends Grant>(
  names: readonly G[],
  fields: {
    readonly default: readonly G[];
    readonly means: string;
    readonly example: readonly G[];
    /** What the refusal says of how the key was written before. */
    readonly before?: string;
  },
) {
  const refusal: ValueRefusal = {
    code: "invalid_type",
    hint: `既定で許可することの名前の配列です: ${names.map((name) => `"${name}"（${grantLabel(name)}）`).join("、")}。${fields.before ?? ""}何も許可しない既定にするには \`[]\` と書き、DevHub の既定に戻すにはキーを消してください。`,
  };
  const says = {
    default: fields.default,
    means: `${fields.means}${UNREADABLE}`,
    example: fields.example,
    refused: () => refusal,
    kept: (grants: readonly G[]) => grantsOf(grants),
    permission: {
      closed: (): readonly G[] => [],
      said: "読み取れないあいだは、既定として何も許可しません（DevHub の既定も使いません）。",
    },
  } satisfies SettingFields<readonly G[]>;
  return {
    schema: { type: "list", of: { type: "enum", values: names } } as const,
    ...says,
  };
}
