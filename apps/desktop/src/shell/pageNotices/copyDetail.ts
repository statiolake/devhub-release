/** 「詳細をコピー」 as a document that says its failures itself offers it. */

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

export type CopyBridge = Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard">;

/** None where the program said no more than is drawn. */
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

/** `again` reads again what was not read. */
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
