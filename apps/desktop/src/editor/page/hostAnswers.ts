/**
 * The answers of a buffer's language servers as one (`docs/extensions.md`,
 * "Hosts and the one RPC").
 */

import type {
  FeatureAnswer,
  RequestFeature,
} from "../../model/languageRequests";
import { hoverSections } from "../../model/languageRequests";

type Merge<F extends RequestFeature> = (
  answers: readonly FeatureAnswer<F>[],
) => FeatureAnswer<F>;

function every<T>(answers: readonly (readonly T[])[]): readonly T[] {
  return answers.flat();
}

/**
 * `first`: only the first server is asked (two formatters, two renames or two
 * outlines are not one).
 */
export const MERGE: { readonly [F in RequestFeature]: "first" | Merge<F> } = {
  definition: every,
  declaration: every,
  typeDefinition: every,
  implementation: every,
  references: every,
  codeAction: every,
  executeCommand: "first",
  hover: (answers) => {
    const hovers = answers.filter((one) => one !== null);
    if (hovers.length === 0) return null;
    return {
      markdown: hoverSections(hovers.map((one) => one.markdown)),
      ...(hovers[0].range === undefined ? {} : { range: hovers[0].range }),
    };
  },
  completion: (lists) => ({
    items: lists.flatMap((one) => one.items),
    incomplete: lists.some((one) => one.incomplete),
  }),
  completionResolve: "first",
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

interface Answerer {
  readonly server: string;
  readonly resolves: boolean;
}

/**
 * The answers something of which goes back to the server that gave it, which
 * each such thing names.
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

export function fromServer<F extends RequestFeature>(
  feature: F,
  answer: FeatureAnswer<F>,
  by: Answerer,
): FeatureAnswer<F> {
  return SIGNED[feature]?.(answer, by) ?? answer;
}

export function mergeAnswers<F extends RequestFeature>(
  feature: F,
  answers: readonly FeatureAnswer<F>[],
): FeatureAnswer<F> {
  const merge = MERGE[feature];
  return merge === "first" ? answers[0] : merge(answers);
}
