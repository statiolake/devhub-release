/**
 * `agent_access`: the grants a holder starts with (`model/grants.ts`), one key
 * for every table that has one. Each is closed to no grants (`docs/secrets.md`,
 * "What the settings permit").
 */

import {
  AGENT_GRANTS_ITEM,
  grantLabel,
  grantReach,
  grantsOf,
  isTerminalGrant,
  TERMINAL_GRANTS_ITEM,
  type Grant,
} from "../grants.js";
import {
  type ValueRefusal,
  type SettingFields,
  BACK_TO_DEFAULT,
  closedWhileUnread,
} from "./declare.js";

export function agentAccess<const G extends Grant>(
  names: readonly G[],
  fields: Required<Pick<SettingFields<readonly G[]>, "default" | "example">> & {
    readonly of: string;
    /** The commands that check and uncheck them for one holder. */
    readonly commands: string;
    /** What else is so, in whole sentences. */
    readonly besides?: string;
    /** What the refusal says of how the key was written before. */
    readonly before?: string;
  },
) {
  const refusal: ValueRefusal = {
    code: "invalid_type",
    hint: `既定で許可することの名前の配列です: ${names.map((name) => `"${name}"（${grantLabel(name)}）`).join("、")}。${fields.before ?? ""}何も許可しない既定にするには \`[]\` と書き、DevHub の${BACK_TO_DEFAULT}`,
  };
  const letsWords = names
    .map((name) => `"${name}"（${grantLabel(name)}）: ${grantReach(name)}`)
    .join("。");
  const [whose, item] = isTerminalGrant(names[0]!)
    ? ["ターミナル", TERMINAL_GRANTS_ITEM]
    : ["エージェント", AGENT_GRANTS_ITEM];
  const says = {
    default: fields.default,
    means: `${fields.of}。${whose}ごとに、マスターがその${whose}のステータスバーの${item}（または${fields.commands}）でチェックを付け外しした許可はその${whose}だけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いている${whose}にもすぐ届く）: ${letsWords}。${fields.besides ?? ""}マスター自身は、どれがなくてもいつでもできる。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。`,
    example: fields.example,
    refused: () => refusal,
    kept: (grants: readonly G[]) => grantsOf(grants),
    permission: {
      closed: (): readonly G[] => [],
      said: closedWhileUnread("何も許可しません"),
    },
  } satisfies SettingFields<readonly G[]>;
  return {
    kind: "setting" as const,
    schema: { type: "list", of: { type: "enum", values: names } } as const,
    ...says,
  };
}
