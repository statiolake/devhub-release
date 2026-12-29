/**
 * Which of a profile's words are keys in plain text, how that is said to the
 * person, and how the Settings window is kept from seeing them.
 */

import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { joined } from "./japaneseSpacing.js";
import {
  type AgentProfile,
  type AgentProfileKind,
  ORCHESTRATOR_LAUNCH_ID,
} from "./agentProfile.js";
import { SECRETS_PAGE, DEFAULT_REF_FORM } from "./secretRef.js";
import type { ProgramWords } from "./configSecrets.js";

/**
 * Which variables hold a key, by name: the one table every check of a
 * plain-text environment reads (`plaintextSecrets`).
 *
 * - `endings`: the last word of a name that makes it a key, each with the
 *   words before it that make it something else: `GH_TOKEN` is a key,
 *   `PAD_TOKEN` a tokenizer's padding token, `GOOGLE_APPLICATION_CREDENTIALS`
 *   the path of a credentials file, not one.
 * - `names`: keys whose name says so only in the middle, or by an
 *   abbreviation (`AWS_BEARER_TOKEN_BEDROCK`, `GITHUB_PAT`).
 *
 * Words are split at `_`, so a name in camelCase (`openaiApiKey`) or run
 * together (`MYAPIKEY`) is not seen: the rule names what it catches, and a
 * key under any other name is the person's to keep out of plain text.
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

/** Whether a variable's name says it holds a key (`SECRET_VARIABLE_NAMES`). */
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

/** The arguments a key is given on, which put it on the command line (`ps`). */
export const SECRET_ARGUMENT_FLAGS: readonly string[] = [
  "--api-key",
  "--token",
];

/**
 * The variable a profile kind's CLI reads in place of a key-giving argument
 * (`SECRET_ARGUMENT_FLAGS`), where its own documentation says so: a key an
 * earlier DevHub kept as that argument is moved to it (`startState`). Only
 * pairs the CLI documents: Cursor's `--api-key <key>` "can also use
 * CURSOR_API_KEY" (Cursor CLI reference, Parameters and Authentication).
 * Any other is never guessed.
 */
export const SECRET_ARGUMENT_VARIABLES: Readonly<
  Partial<Record<AgentProfileKind, Readonly<Record<string, string>>>>
> = {
  cursor: { "--api-key": "CURSOR_API_KEY" },
};

/**
 * One key-giving argument of an argv: its flag, the value it gives (none
 * when the flag is the last argument), and where that value is: `args[at]`,
 * `--flag=<value>` when `joined`, else the argument after the flag.
 */
export interface SecretArgument {
  readonly flag: string;
  readonly value: string | undefined;
  readonly at: number;
  readonly joined: boolean;
}

export function secretArguments(args: readonly string[]): SecretArgument[] {
  const found: SecretArgument[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    for (const flag of SECRET_ARGUMENT_FLAGS) {
      if (argument === flag) {
        found.push({
          flag,
          value: args[index + 1],
          at: index + 1,
          joined: false,
        });
        index += 1;
        break;
      }
      if (argument.startsWith(`${flag}=`)) {
        found.push({
          flag,
          value: argument.slice(flag.length + 1),
          at: index,
          joined: true,
        });
        break;
      }
    }
  }
  return found;
}

/**
 * What of a profile carries a key as plain text: a variable named like one
 * with a value (an empty one only takes an inherited key away), and an
 * argument that gives one. Both belong in DevHub's secret store, named by a
 * reference in the profile's `secret_env`.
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

/** What gives each of those keys, as the person is told: `env OPENAI_API_KEY`, `引数 --api-key`. */
export function plaintextNames(
  found: ReturnType<typeof plaintextSecrets>,
): string[] {
  return [
    ...found.variables.map((name) => `env ${name}`),
    ...found.arguments.map((each) => `引数 ${each.flag}`),
  ];
}

/** What a table of variables says of a key in it: not to be written there, and never saved. */
export const keysNotWritten = (): string =>
  `キーは書かない: ${secretRuleSentence()} 値のあるものは保存せず`;

/**
 * The rule (`SECRET_VARIABLE_NAMES`, `SECRET_ARGUMENT_FLAGS`) as the person
 * is told it, made from the table itself: every notice, every refusal and the
 * settings reference say it in these words, and say what it cannot see.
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
 * `plaintextSecrets` as a sentence, or none when there is nothing: for one
 * of the settings' profiles, or for the orchestrator's own (`[orchestrator]
 * env`, which has no `secrets` of its own).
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
  return `${joined(where, "が")}キーを平文で渡している（${named.join(", ")}）ため、DevHub は${what}を始めませんでした。平文のキーは設定ファイルにも起動のコマンドラインにも残ります。キーは${SECRETS_PAGE}で ${DEFAULT_REF_FORM} として登録し、${SETTINGS_FILE_NAME} で、${joined(where, "の")} env から secret_env に移して参照で書いてください: secret_env = { GITHUB_TOKEN = "devhub://local/github-token" }。引数で渡しているキーは、その CLI が読む変数で secret_env に書きます。${secretRuleSentence()}`;
}

/**
 * What the Settings window is sent in place of a key the file gives as
 * plain text (`maskPlaintext`): the value never crosses to a page. Sent back
 * unchanged, it is the file's value again (`unmaskPlaintext`); anything else
 * in its place is a key the save would add, and is refused.
 */
export const PLAINTEXT_KEPT = `（${SETTINGS_FILE_NAME} に書いたまま）`;

/** A program's words with each plain-text key replaced by `PLAINTEXT_KEPT`. */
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
 * `maskPlaintext` undone against what the file says (`written`): a variable
 * still `PLAINTEXT_KEPT` is the file's value under the same name, and the
 * n-th key argument of a flag still `PLAINTEXT_KEPT` is the file's n-th of
 * that flag. One with nothing to come back to stays the mark, which a save
 * refuses (`validateConfig`).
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

/** How many minutes old a file a secret is delivered in is before a placement sweeps it (`main/secrets/secretLaunch.ts`): no start waits this long. */
export const SWEEP_MINUTES = 10;
