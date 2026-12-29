/**
 * What the names in `settings.toml` are held to, wherever one is: an entry's
 * `id`, a model, an environment variable's name, and the variables of a program.
 */

import { firstTwice } from "../twice.js";
import { MIGRATE_SECRETS, DEFAULT_REF_FORM } from "../secretRef.js";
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

/** What the id of an entry is (`idRefusal`), beside its type. */
export const ID_NOTE = `（${SLUG_WORDS}。重複なし）`;

/** Why `id` is not the id of an entry. */
export function idRefusal(id: string): ValueRefusal | undefined {
  return isSlug(id) ? undefined : { code: "invalid_id" };
}

/** Why `name` is not what an entry is called. */
export function profileNameRefusal(name: string): ValueRefusal | undefined {
  const problem = agentNameProblem(name);
  return problem === undefined
    ? undefined
    : { code: "invalid_profile", hint: AGENT_NAME_PROBLEMS[problem] };
}

/** What a model a CLI is started on is held to, a value that is none refused by `code`. */
export function modelNameRule(code: ValidationCode) {
  return {
    refused: code,
    takes: "1 つのモデル名（別名か完全な ID）",
    rule: (name: string): ValueRefusal | undefined =>
      isModelName(name) ? undefined : { code },
  };
}

/** What is said of the entries at `one` and `other`, which have one `id`. */
export function sameId(one: TomlPath, other: TomlPath): string {
  return `${spelled(one)} と ${spelled(other)} の id が同じです。どちらかの id を変えてください。`;
}

/** The rule of a list of things known by their `id`: each its own. */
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

/** What the declaration of a table of variables says of its key; its `type` is said here. */
type SaidOfTable = Required<Omit<SaidOfKey, "type">>;

/** `env`: the variables of a program, by name. One may be a key in plain text. */
export function variables<const F extends SaidOfTable>(says: F) {
  return {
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

/** `secret_env`: the variables whose values are secrets, each by its reference. */
export function secretVariables<const F extends SaidOfTable>(
  use: SecretFor,
  says: F,
) {
  return {
    each: secretReference(use),
    named: variableRefusal,
    type: "table NAME = secret reference",
    ...says,
  };
}

/** What the command that moves the store does to a line, `from`, that is now the key `to`. */
export const migrates = (from: string, to: string): string =>
  `コマンドラインの「${MIGRATE_SECRETS}」を実行すると、保存先の項目を \`${DEFAULT_REF_FORM}\` に移し、${from} を \`${to}\` に書き換えます。`;

/** `secrets`, where `secret_env` is: names of DevHub's store, not references. */
export const SECRETS_MOVED = {
  moved: `変数とシークレットの参照の組 \`secret_env = { VAR = "${DEFAULT_REF_FORM}" }\` で書きます。${migrates("`secrets`", "secret_env")}`,
};

/** What the secret a key names is for. */
type SecretFor = NonNullable<SettingFields<unknown>["secret"]>;

/** One secret, by its reference, under a name. */
export function secretReference(use: SecretFor) {
  return setting(
    { type: "string" },
    { means: "", example: "devhub://local/github-token", secret: use },
  );
}

/** The variables a table gives a program: `secret_env`'s, each by its reference. */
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
