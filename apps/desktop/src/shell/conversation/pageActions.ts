import type { ConversationActions } from "./ConversationContext";
import { shellBridge } from "../window/bridge";

/** What the window's pages put on the clipboard, save and show in a menu for what they draw, whoever it is of. */
export function pageActions(): Pick<
  ConversationActions,
  | "writeClipboard"
  | "writeClipboardImage"
  | "writeClipboardRich"
  | "saveSlidesPdf"
  | "saveSlideImages"
  | "readWebPicture"
  | "showContextMenu"
  | "copyText"
> {
  const bridge = shellBridge();
  return {
    writeClipboard: (text) => bridge.writeClipboard(text),
    writeClipboardImage: (png) => bridge.writeClipboardImage(png),
    writeClipboardRich: (content) => bridge.writeClipboardRich(content),
    saveSlidesPdf: (request) => bridge.saveSlidesPdf(request),
    saveSlideImages: (request) => bridge.saveSlideImages(request),
    readWebPicture: (url) => bridge.readWebPicture(url),
    showContextMenu: (request) => bridge.showContextMenu(request),
    copyText: (text) => bridge.copyText(text),
  };
}
