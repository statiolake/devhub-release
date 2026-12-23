/**
 * The answers of a buffer's language servers as one (`docs/language-servers.md`):
 * each says who gave it where something goes back there (`SIGNED`), and
 * several are merged by their feature (`MERGE`).
 */

import type {
  FeatureAnswer,
  RequestFeature,
} from "../../model/languageRequests";

/** Between two hovers' texts. */
export const HOVER_SEPARATOR = "\n\n---\n\n";

type Merge<F extends RequestFeature> = (
  answers: readonly FeatureAnswer<F>[],
) => FeatureAnswer<F>;

/** Every server's, in order. */
function every<T>(answers: readonly (readonly T[])[]): readonly T[] {
  return answers.flat();
}

/**
 * How the answers of several servers are one: `first`, only the first
 * server is asked (two formatters, two renames or two outlines are not one);
 * else what makes one of them.
 */
export const MERGE: { readonly [F in RequestFeature]: "first" | Merge<F> } = {
  definition: every,
  declaration: every,
  typeDefinition: every,
  implementation: every,
  references: every,
  codeAction: every,
  executeCommand: "first",
  // The texts one after another.
  hover: (answers) => {
    const hovers = answers.filter((one) => one !== null);
    if (hovers.length === 0) return null;
    return {
      markdown: hovers.map((one) => one.markdown).join(HOVER_SEPARATOR),
      ...(hovers[0].range === undefined ? {} : { range: hovers[0].range }),
    };
  },
  // Every item; incomplete if any is.
  completion: (lists) => ({
    items: lists.flatMap((one) => one.items),
    incomplete: lists.some((one) => one.incomplete),
  }),
  completionResolve: "first",
  // Every ghost text item, each naming its server.
  inlineCompletion: (lists) => ({ items: lists.flatMap((one) => one.items) }),
  signatureHelp: "first",
  rename: "first",
  prepareRename: "first",
  rangeFormatting: "first",
  formatting: "first",
  documentSymbol: "first",
  semanticTokens: "first",
  semanticTokensRange: "first",
};

/** Who answered: its name, and whether it resolves completion items. */
interface Answerer {
  readonly server: string;
  readonly resolves: boolean;
}

/**
 * The answers something of which goes back to the server that gave it: a
 * code action's command, a ghost text item's command and events, and a
 * completion item when its server resolves them. Each such thing names it.
 */
const SIGNED: {
  readonly [F in RequestFeature]?: (
    answer: FeatureAnswer<F>,
    by: Answerer,
  ) => FeatureAnswer<F>;
} = {
  codeAction: (actions, { server }) =>
    actions.map((one) => ({ ...one, server })),
  completion: (list, { server, resolves }) =>
    resolves
      ? {
          ...list,
          items: list.items.map((one) => ({ ...one, resolveBy: server })),
        }
      : list,
  inlineCompletion: ({ items }, { server }) => ({
    items: items.map((one) => ({ ...one, server })),
  }),
};

/** `answer` as `by` gave it: with its name where something goes back there. */
export function fromServer<F extends RequestFeature>(
  feature: F,
  answer: FeatureAnswer<F>,
  by: Answerer,
): FeatureAnswer<F> {
  return SIGNED[feature]?.(answer, by) ?? answer;
}

/** Several servers' answers to one request, as one. */
export function mergeAnswers<F extends RequestFeature>(
  feature: F,
  answers: readonly FeatureAnswer<F>[],
): FeatureAnswer<F> {
  const merge = MERGE[feature];
  return merge === "first" ? answers[0] : merge(answers);
}
