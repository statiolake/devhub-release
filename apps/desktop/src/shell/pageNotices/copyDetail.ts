/**
 * 「詳細をコピー」 as a document that says its failures itself offers it: the
 * Settings, Task Manager and Token Manager windows, and the phone. What it
 * copies is what the window's notices copy (`copiedDetail`,
 * `model/notice.ts`).
 */

import type { Bridge } from "../../ipc/calls";
import type { CLIPBOARD_CALLS } from "../../ipc/clipboard";
import {
  COPY_DETAIL_LABEL,
  copiedDetail,
  type Notice,
  type NoticeAction,
} from "../../model/notice";
import { RETRY_LABEL } from "../../model/noticeWords";
import { pageBridge } from "../bridge";

/** What every document that says its failures itself has for it. */
export type CopyBridge = Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard">;

/** The button for `said`; none where the program said no more than is drawn. */
export function copyDetail(said: Notice): NoticeAction | undefined {
  const detail = copiedDetail(said);
  return detail === undefined
    ? undefined
    : {
        label: COPY_DETAIL_LABEL,
        copies: true,
        run: () => {
          void pageBridge<CopyBridge>("current").writeClipboard(detail);
        },
      };
}

/** The buttons of what was not read: `again` reads it again, and `said` is copied. */
export function retryActions(
  said: Notice,
  again: () => void,
): {
  readonly primary: NoticeAction;
  readonly quiet: NoticeAction | undefined;
} {
  return {
    primary: { label: RETRY_LABEL, run: again },
    quiet: copyDetail(said),
  };
}
