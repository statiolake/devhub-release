/**
 * Which of a profile's words are keys in plain text, how that is said to the
 * person, and how the Settings window is kept from seeing them.
 */

import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { joined } from "./japaneseSpacing.js";
import { flagAt, type FlagGiven } from "./cliDefaults.js";
import {
  type AgentProfile,
  type AgentProfileKind,
  ORCHESTRATOR_LAUNCH_ID,
} from "./agentProfile.js";
import { SECRETS_PAGE, DEFAULT_REF_FORM } from "./secretRef.js";
import type { ProgramWords } from "./configSecrets.js";

export const PLAIN_KEY_STAYS_IN = "設定ファイルにも起動のコマンドラインにも";

/**
 * Which variables hold a key, by name.
 * - `endings`: the last word of a name that makes it a key, each with the words
 *   before it that make it something else: `GH_TOKEN` is a key, `PAD_TOKEN` a
 *   tokenizer's padding token, `GOOGLE_APPLICATION_CREDENTIALS` the path of a
 *   credentials file, not one.
 * - `names`: keys whose name says so only in the middle, or by an abbreviation.
 *
 * A name in camelCase or run together is not seen, and the rule tells the
 * person so (`secretRuleSentence`).
 */
export const SECRET_VARIABLE_NAMES: {
  readonly endings: Readonly<Record<string, readonly string[]>>;
  readonly names: readonly string[];
} = {
  endings: {
    KEY: [
      "CACHE",
      "FOREIGN",
      "HOT",
      "IDEMPOTENCY",
      "PARTITION",
      "PUBLIC",
      "SORT",
    ],
    APIKEY: [],
    TOKEN: [
      "BOS",
      "CLS",
      "CONTINUATION",
      "END",
      "EOS",
      "MASK",
      "MAX",
      "NEXT",
      "PAD",
      "PAGE",
      "SEP",
      "SKIP",
      "START",
      "UNK",
    ],
    SECRET: ["NO"],
    PASSWORD: [],
    PASSWD: [],
    CREDENTIAL: [],
    CREDENTIALS: ["APPLICATION"],
  },
  names: ["AWS_BEARER_TOKEN_BEDROCK", "GITHUB_PAT"],
};

export function isSecretVariableName(name: string): boolean {
  const upper = name.toUpperCase();
  if (SECRET_VARIABLE_NAMES.names.includes(upper)) return true;
  const words = upper.split("_").filter((word) => word !== "");
  const last = words.at(-1);
  if (last === undefined) return false;
  const not = SECRET_VARIABLE_NAMES.endings[last];
  if (not === undefined) return false;
  const before = words.at(-2);
  return before === undefined || !not.includes(before);
}

/** They put it on the command line, which `ps` shows. */
export const SECRET_ARGUMENT_FLAGS: readonly string[] = [
  "--api-key",
  "--token",
];

/**
 * The variable a profile kind's CLI reads in place of a key-giving argument: a
 * key an earlier DevHub kept as that argument is moved to it (`startState`).
 * Only pairs the CLI's own documentation gives, never a guess: Cursor's
 * `--api-key <key>` "can also use CURSOR_API_KEY" (Cursor CLI reference,
 * Parameters and Authentication).
 */
export const SECRET_ARGUMENT_VARIABLES: Readonly<
  Partial<Record<AgentProfileKind, Readonly<Record<string, string>>>>
> = {
  cursor: { "--api-key": "CURSOR_API_KEY" },
};

export interface SecretArgument extends FlagGiven {
  readonly flag: string;
}

export function secretArguments(args: readonly string[]): SecretArgument[] {
  const found: SecretArgument[] = [];
  for (let index = 0; index < args.length; index += 1)
    for (const flag of SECRET_ARGUMENT_FLAGS) {
      const given = flagAt(args, index, flag);
      if (given === undefined) continue;
      found.push({ flag, ...given });
      index = given.at;
      break;
    }
  return found;
}

/**
 * What of a profile carries a key as plain text. A variable with an empty value
 * only takes an inherited key away.
 */
export function plaintextSecrets({ env, args }: ProgramWords): {
  readonly variables: string[];
  readonly arguments: readonly SecretArgument[];
} {
  const variables = Object.entries(env)
    .filter(([name, value]) => value !== "" && isSecretVariableName(name))
    .map(([name]) => name);
  return { variables, arguments: secretArguments(args) };
}

export function plaintextNames(
  found: ReturnType<typeof plaintextSecrets>,
): string[] {
  return [
    ...found.variables.map((name) => `env ${name}`),
    ...found.arguments.map((each) => `引数 ${each.flag}`),
  ];
}

export const keysNotWritten = (): string =>
  `キーは書かない: ${secretRuleSentence()} 値のあるものは保存せず`;

/**
 * The rule as the person is told it, made from the tables themselves, with what
 * it cannot see.
 */
export function secretRuleSentence(): string {
  const { endings, names } = SECRET_VARIABLE_NAMES;
  const ends = Object.keys(endings).map((ending) => `_${ending}`);
  const not = Object.entries(endings).flatMap(([ending, before]) =>
    before.map((word) => `${word}_${ending}`),
  );
  return `DevHub がキーとみなすのは、値のある変数のうち名前が ${ends.join("、")} で終わるもの（${not.join("、")} を除く）、その語だけのもの（${Object.keys(endings)[0]!} など）、${names.join("、")}（名前の大文字と小文字は区別しません）と、引数の ${SECRET_ARGUMENT_FLAGS.join("、")} です。camelCase や区切りのない名前（openaiApiKey、MYAPIKEY）はキーと見分けられないので、キーはすべて secret_env に書いてください。`;
}

/**
 * Undefined when there is none. `owner` may be the orchestrator's own launch
 * (`[orchestrator] env`).
 */
export function plaintextSecretsProblem(
  owner: Pick<AgentProfile, "id" | "displayName">,
  words: ProgramWords,
): string | undefined {
  const found = plaintextSecrets(words);
  const named = plaintextNames(found);
  if (named.length === 0) return undefined;
  const where =
    owner.id === ORCHESTRATOR_LAUNCH_ID
      ? "[orchestrator]"
      : `プロファイル ${owner.displayName}（[[agent_profiles]]）`;
  const what =
    owner.id === ORCHESTRATOR_LAUNCH_ID
      ? "Orchestrator のセッション"
      : `プロファイル ${owner.displayName} `;
  return `${joined(where, "が")}キーを平文で渡している（${named.join(", ")}）ため、DevHub は${what}を始めませんでした。平文のキーは${PLAIN_KEY_STAYS_IN}残ります。キーは${SECRETS_PAGE}で ${DEFAULT_REF_FORM} として登録し、${SETTINGS_FILE_NAME} で、${joined(where, "の")} env から secret_env に移して参照で書いてください: secret_env = { GITHUB_TOKEN = "devhub://local/github-token" }。引数で渡しているキーは、その CLI が読む変数で secret_env に書きます。${secretRuleSentence()}`;
}

/**
 * What the Settings window is sent in place of a key the file gives as plain
 * text: the value never crosses to a page.
 */
export const PLAINTEXT_KEPT = `（${SETTINGS_FILE_NAME} に書いたまま）`;

export function maskPlaintext({ env, args }: ProgramWords): ProgramWords {
  const masked = { ...env };
  for (const name of plaintextSecrets({ env, args }).variables)
    masked[name] = PLAINTEXT_KEPT;
  const out = [...args];
  for (const each of secretArguments(args)) {
    if (each.value === undefined) continue;
    out[each.at] = each.joined
      ? `${each.flag}=${PLAINTEXT_KEPT}`
      : PLAINTEXT_KEPT;
  }
  return { env: masked, args: out };
}

/**
 * `maskPlaintext` undone against what the file says (`written`): a variable's
 * by its name, an argument's by its place among those of its flag. A mark with
 * nothing to come back to stays, and a save refuses it (`plaintextAdded`).
 */
export function unmaskPlaintext(
  { env, args }: ProgramWords,
  written: ProgramWords | undefined,
): ProgramWords {
  const restored = { ...env };
  for (const [name, value] of Object.entries(env)) {
    const before = written?.env[name];
    if (
      value === PLAINTEXT_KEPT &&
      before !== undefined &&
      before !== "" &&
      isSecretVariableName(name)
    )
      restored[name] = before;
  }
  const out = [...args];
  const theirs = written === undefined ? [] : secretArguments(written.args);
  const seen = new Map<string, number>();
  for (const each of secretArguments(args)) {
    const nth = seen.get(each.flag) ?? 0;
    seen.set(each.flag, nth + 1);
    if (each.value !== PLAINTEXT_KEPT) continue;
    const before = theirs.filter((one) => one.flag === each.flag)[nth]?.value;
    if (before === undefined) continue;
    out[each.at] = each.joined ? `${each.flag}=${before}` : before;
  }
  return { env: restored, args: out };
}

/**
 * How old a file a secret is delivered in is before a placement sweeps it
 * (`main/secrets/secretLaunch.ts`): no start waits this long.
 */
export const SWEEP_MINUTES = 10;
