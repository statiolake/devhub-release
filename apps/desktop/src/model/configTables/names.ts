/** What the names in `settings.toml` are held to, wherever one is. */

import { firstTwice } from "../twice.js";
import { migrates, DEFAULT_REF_FORM } from "../secretRef.js";
import { isModelName } from "../agentModel.js";
import type { ValidationCode } from "../configError.js";
import { AGENT_NAME_PROBLEMS, agentNameProblem } from "../agentName.js";
import { isEnvironmentName, isArgument } from "../agentProfile.js";
import { isSlug, SLUG_WORDS } from "../ids.js";
import {
  setting,
  type SaidOfKey,
  type SettingFields,
  type ValueRefusal,
} from "./declare.js";
import { spelled, type TomlPath } from "../tomlPath.js";

export const ID_NOTE = `（${SLUG_WORDS}。重複なし）`;

export function idRefusal(id: string): ValueRefusal | undefined {
  return isSlug(id) ? undefined : { code: "invalid_id" };
}

export function profileNameRefusal(name: string): ValueRefusal | undefined {
  const problem = agentNameProblem(name);
  return problem === undefined
    ? undefined
    : { code: "invalid_profile", hint: AGENT_NAME_PROBLEMS[problem] };
}

export function modelNameRule(code: ValidationCode) {
  return {
    refused: code,
    takes: "1 つのモデル名（別名か完全な ID）",
    rule: (name: string): ValueRefusal | undefined =>
      isModelName(name) ? undefined : { code },
  };
}

export function sameId(one: TomlPath, other: TomlPath): string {
  return `${spelled(one)} と ${spelled(other)} の id が同じです。どちらかの id を変えてください。`;
}

export function idsDiffer(
  entries: readonly { readonly id: string }[],
  path: TomlPath,
): ValueRefusal | undefined {
  const twice = firstTwice(entries, ({ id }) => id);
  return twice === undefined
    ? undefined
    : {
        code: "duplicate_identity",
        at: [twice.at, "id"],
        hint: sameId([...path, twice.at], [...path, twice.before]),
      };
}

function variableRefusal(name: string): ValueRefusal | undefined {
  return isEnvironmentName(name)
    ? undefined
    : { code: "invalid_environment_key" };
}

type SaidOfTable = Required<Omit<SaidOfKey, "type">>;

export function variables<const F extends SaidOfTable>(says: F) {
  return {
    kind: "named" as const,
    each: setting(
      { type: "string" },
      {
        means: "",
        example: "",
        mayHoldKey: true,
        rule: (value) =>
          isArgument(value) ? undefined : { code: "invalid_string" },
      },
    ),
    named: variableRefusal,
    type: "table NAME = string",
    ...says,
  };
}

export function secretVariables<const F extends SaidOfTable>(
  use: SecretFor,
  says: F,
) {
  return {
    kind: "named" as const,
    each: secretReference(use),
    named: variableRefusal,
    type: "table NAME = secret reference",
    ...says,
  };
}

/** `secrets`, where `secret_env` is: names of DevHub's store, not references. */
export const SECRETS_MOVED = {
  kind: "moved",
  moved: `変数とシークレットの参照の組 \`secret_env = { VAR = "${DEFAULT_REF_FORM}" }\` で書きます。${migrates("`secrets` を `secret_env` に")}`,
} as const;

type SecretFor = NonNullable<SettingFields<unknown>["secret"]>;

export function secretReference(use: SecretFor) {
  return setting(
    { type: "string" },
    { means: "", example: "devhub://local/github-token", secret: use },
  );
}

export interface VariableTables {
  readonly env: Readonly<Record<string, string>>;
  readonly secret_env?: Readonly<Record<string, string>>;
}

/**
 * No variable of `secret_env` is in `env` too: one variable, one source, or
 * which value the program sees would be left to the order the two are applied
 * in. `path`: the table that has both.
 */
export function oneSourceEach(
  { env, secret_env = {} }: VariableTables,
  path: TomlPath,
): ValueRefusal | undefined {
  const twice = Object.keys(secret_env).find((key) => Object.hasOwn(env, key));
  return twice === undefined
    ? undefined
    : {
        code: "invalid_profile_secret",
        at: ["secret_env", twice],
        hint: `${twice} が ${spelled([...path, "env"])} と ${spelled([...path, "secret_env"])} の両方にあります。変数は片方にだけ書いてください: シークレットなら secret_env に参照で、そうでなければ env に。`,
      };
}
