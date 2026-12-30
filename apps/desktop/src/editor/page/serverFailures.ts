/**
 * A language server's request that failed, said once while it fails: one that
 * fails on every keystroke (completion, semantic tokens) is one failure until
 * that server answers that request again.
 *
 * It is not Vim's to say, since the person typed nothing wrong: it goes to
 * DevHub's notices.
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

  failed(server: string, what: string, error: unknown): void {
    const key = `${server}\n${what}`;
    if (this.#failing.has(key)) return;
    this.#failing.add(key);
    this.say(`${server}: ${failureText(error)}`);
  }

  /** Its next failure is news. */
  answered(server: string, what: string): void {
    this.#failing.delete(`${server}\n${what}`);
  }
}

export interface ServersAsked {
  /** None: no language server has it. */
  features(model: monaco.editor.ITextModel): LanguageFeatures | undefined;
  readonly failures: ServerFailures;
}

/**
 * Null where none provides `feature`, it was cancelled, or it failed (and that
 * is said).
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
