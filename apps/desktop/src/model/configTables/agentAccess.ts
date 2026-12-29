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
import {
  type ValueRefusal,
  type SettingFields,
  BACK_TO_DEFAULT,
} from "./declare.js";

/** An `agent_access`, whose names are `names`. */
export function agentAccess<const G extends Grant>(
  names: readonly G[],
  fields: {
    readonly default: readonly G[];
    /** What the key is the default of. */
    readonly of: string;
    /** Whose checks they are: each has its own. */
    readonly whose: "エージェント" | "ターミナル";
    /** The item of its status bar that has the checks, and the commands that do. */
    readonly item: string;
    readonly commands: string;
    /** Each name, and what it lets an Agent do. */
    readonly lets: string;
    readonly example: readonly G[];
    /** What the refusal says of how the key was written before. */
    readonly before?: string;
  },
) {
  const refusal: ValueRefusal = {
    code: "invalid_type",
    hint: `既定で許可することの名前の配列です: ${names.map((name) => `"${name}"（${grantLabel(name)}）`).join("、")}。${fields.before ?? ""}何も許可しない既定にするには \`[]\` と書き、DevHub の${BACK_TO_DEFAULT}`,
  };
  const says = {
    default: fields.default,
    means: `${fields.of}。${fields.whose}ごとに、マスターがその${fields.whose}のステータスバーの${fields.item}の項目（または${fields.commands}）でチェックを付け外しした許可はその${fields.whose}だけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いている${fields.whose}にもすぐ届く）: ${fields.lets}決めるのはマスター: エージェントは頼まれずにこのキーを書かない。`,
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
