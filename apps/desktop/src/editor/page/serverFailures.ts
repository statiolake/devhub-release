/**
 * A language server's request that failed, said once while it fails.
 *
 * Not Vim's to say: the person typed nothing wrong, a server (an extension's)
 * failed. So it goes to DevHub's notices, through the page's `raiseFailure`
 * (`EditorPagePorts.failed`), not the editor's message row. A request that
 * fails on every keystroke (completion, semantic tokens) is one notice until
 * that server answers that request again: level-triggered, as every standing
 * failure is.
 */

import { failureText } from "../../model/failure";
import type {
  FeatureAnswer,
  Feature,
  RequestAt,
  RequestFeature,
} from "../../model/languageRequests";
import type { LanguageFeatures } from "../core/languageFeatures";
import type { monaco } from "../monaco/load";

export class ServerFailures {
  readonly #failing = new Set<string>();

  constructor(private readonly say: (text: string) => void) {}

  /** Server `server`'s `what` request failed with `error`. */
  failed(server: string, what: string, error: unknown): void {
    const key = `${server}\n${what}`;
    if (this.#failing.has(key)) return;
    this.#failing.add(key);
    this.say(`${server}: ${failureText(error)}`);
  }

  /** It answered `what` again: its next failure is news. */
  answered(server: string, what: string): void {
    this.#failing.delete(`${server}\n${what}`);
  }
}

/** What a provider of Monaco's asks: the servers of the buffer `model` is, and where their failures are said. */
export interface ServersAsked {
  /** The language servers of the buffer `model` is (none: it has none). */
  features(model: monaco.editor.ITextModel): LanguageFeatures | undefined;
  readonly failures: ServerFailures;
}

/**
 * A provider of Monaco's asks `model`'s servers `feature`, cancelled with
 * Monaco's `token`: their answer, or null where none provides it, it was
 * cancelled, or it failed (said, `ServerFailures`).
 */
export async function askServers<F extends RequestFeature & Feature>(
  { features: featuresOf, failures }: ServersAsked,
  model: monaco.editor.ITextModel,
  feature: F,
  at: RequestAt<F>,
  token: monaco.CancellationToken,
): Promise<FeatureAnswer<F> | null> {
  const features = featuresOf(model);
  if (!features?.provides(feature)) return null;
  const pending = features.request(feature, at);
  const cancelled = token.onCancellationRequested(() => {
    pending.cancel();
  });
  try {
    const answer = await pending.settled;
    failures.answered(pending.server, feature);
    return answer;
  } catch (error) {
    if (!token.isCancellationRequested)
      failures.failed(pending.server, feature, error);
    return null;
  } finally {
    cancelled.dispose();
  }
}
