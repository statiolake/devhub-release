/**
 * One window's signature help: the core's `SignaturePopup` over the buffer's
 * language servers and the page's float. An answer that comes after a newer
 * ask, after `close` or from a request the window's text has moved on from is
 * dropped.
 */

import type { ServerFailures } from "./serverFailures";
import type {
  Floats,
  LanguageFeatures,
  SignaturePopup,
} from "../core/languageFeatures";
import { signatureMarkdown } from "../core/insert/signature";
import type { PendingAnswer } from "../core/pending";
import type { Pos } from "../core/types";

export function windowSignature(options: {
  features: LanguageFeatures;
  floats: Floats;
  /** The buffer's: the label is drawn as a code block of it. */
  language(): string;
  /** The primary's place. */
  cursor(): Pos;
  /** Says, at the cursor, that there is no help. */
  report(text: string): void;
  failures: ServerFailures;
}): SignaturePopup {
  let shown = false;
  let asking: PendingAnswer<unknown> | undefined;
  /** Counts asks and closes: an answer is for the ask that has this number. */
  let epoch = 0;
  const close = () => {
    epoch += 1;
    asking?.cancel();
    asking = undefined;
    if (shown) options.floats.close();
    shown = false;
  };
  return {
    visible: () => shown || asking !== undefined,
    close,
    open(how = {}) {
      if (!options.features.provides("signatureHelp")) return;
      const at = options.cursor();
      const mine = ++epoch;
      asking?.cancel();
      const pending = options.features.request("signatureHelp", {
        pos: at,
        ...(how.trigger === undefined ? {} : { trigger: how.trigger }),
      });
      asking = pending;
      void pending.settled.then(
        (help) => {
          if (epoch !== mine) return;
          asking = undefined;
          options.failures.answered(pending.server, "signatureHelp");
          const markdown =
            help === null
              ? undefined
              : signatureMarkdown(help, options.language());
          if (markdown === undefined) {
            if (shown) options.floats.close();
            shown = false;
            if (how.auto !== true)
              options.report("シグネチャヘルプはありません");
            return;
          }
          options.floats.open({
            at,
            markdown,
            prefer: "above",
            follows: true,
          });
          shown = true;
        },
        (error: unknown) => {
          if (epoch !== mine) return;
          asking = undefined;
          options.failures.failed(pending.server, "signatureHelp", error);
        },
      );
    },
  };
}
