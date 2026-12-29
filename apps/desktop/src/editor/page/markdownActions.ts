/**
 * What Markdown drawn on the Editor's page can ask of it: a copy as text.
 * There is no Agent, no native menu (a right-click is dismissed), and what
 * else is asked is refused, named, `where` it was asked.
 */

import { Refusal } from "../../model/refusal";
import type { ConversationActions } from "../../shell/conversation/ConversationContext";
import { noAgentActions } from "../../shell/conversation/agentAsks";

export function markdownActions(
  ports: Pick<ConversationActions, "writeClipboard" | "reportFailure">,
  where: string,
): ConversationActions {
  const refuse = (what: string) => () =>
    Promise.reject(new Refusal(`${where}では、${what}はできません`));
  const saveSlides = refuse("スライドの保存");
  return {
    ...noAgentActions(refuse("この操作")),
    writeClipboard: ports.writeClipboard,
    copyText: async (text) => ports.writeClipboard(await text),
    writeClipboardImage: refuse("画像のコピー"),
    writeClipboardRich: refuse("リッチテキストのコピー"),
    saveSlidesPdf: saveSlides,
    saveSlideImages: saveSlides,
    readWebPicture: refuse("画像の読み込み"),
    showContextMenu: () => Promise.resolve(undefined),
    openLink: refuse("リンクを開く操作"),
    openFile: refuse("ファイルを開く操作"),
    reportFailure: ports.reportFailure,
  };
}
