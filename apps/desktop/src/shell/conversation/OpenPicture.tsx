/** What can be done with a picture that is shown, wherever it came from. */

import { cutExtension, baseName } from "../../model/pathNames";
import { dataUrl } from "../../model/bytes";
import { toBase64 } from "../../model/base64";
import { pressesControl } from "../../model/keyPress";
import { createContext, useContext, useState } from "react";
import { stepTo } from "../accessibility/roleKeys";
import { named } from "../components/named";
import {
  useConversationActions,
  type ConversationActions,
} from "./ConversationContext";
import { pngOf } from "./diagramCopy";
import { Lightbox, LightboxPicture, useEnlarged } from "./Lightbox";
import { imageMenu, linkMenuHandlers, type MenuHandlers } from "./linkMenu";
import { Picture, type PictureSource } from "./Picture";
import { holdsItsBytes, RemotePicture, usePictureShown } from "./RemotePicture";

/** Whether what is drawn is a link's own words (a badge): a press and the menu there are the link's. */
export const InLinkContext = createContext(false);

export const openLabel = (alt: string) => `${alt || "画像"} を開く`;

/** The file name a picture is saved under, without an ending: its own at its address, else `name`. */
function savedName(src: string, name: string): string {
  const at = holdsItsBytes(src) ? name : (URL.parse(src)?.pathname ?? "/");
  return cutExtension(baseName(at))[0].replaceAll("/", "") || "image";
}

/** The picture at `src` as PNG bytes; one from the web is read by main, for a page may not read what it draws from another origin. */
async function pngAt(
  src: string,
  { readWebPicture }: Pick<ConversationActions, "readWebPicture">,
): Promise<Uint8Array> {
  if (holdsItsBytes(src)) return pngOf(src);
  const { mediaType, bytes } = await readWebPicture(src);
  return pngOf(dataUrl(mediaType, toBase64(bytes)));
}

/** `open` opens it large, `name` is what it is called. */
export function usePictureMenu(
  src: string,
  name: string,
  open: () => void,
): MenuHandlers {
  const actions = useConversationActions();
  return linkMenuHandlers(
    () =>
      imageMenu({
        open,
        copyImage: () => actions.writeClipboardImage(pngAt(src, actions)),
        saveImage: async () =>
          actions.saveSlideImages({
            images: [await pngAt(src, actions)],
            name: savedName(src, name),
          }),
      }),
    actions,
  );
}

export function OpenPicture({ src, alt }: PictureSource) {
  const inLink = useContext(InLinkContext);
  const { enlarged, enlarge, onClick, close } = useEnlarged();
  const menu = usePictureMenu(src, alt, enlarge);
  return (
    <>
      <RemotePicture src={src} alt={alt}>
        {({ onError, takesKeys }) => (
          <Picture
            src={src}
            alt={alt}
            boxed
            className={inLink ? undefined : "conversation-picture-open"}
            onError={onError}
            press={
              inLink
                ? undefined
                : {
                    ref: takesKeys,
                    role: "button",
                    tabIndex: 0,
                    ...named(openLabel(alt), alt),
                    onClick,
                    onContextMenu: menu.onContextMenu,
                    onKeyDown: (event) => {
                      const pressed = pressesControl(event);
                      if (pressed === undefined) return menu.onKeyDown(event);
                      event.preventDefault();
                      if (pressed === "press") enlarge();
                    },
                  }
            }
          />
        )}
      </RemotePicture>
      {enlarged ? (
        <ImageLightbox images={[{ src, alt }]} start={0} onClose={close} />
      ) : null}
    </>
  );
}

/** Pictures opened large, one at a time, ←/→ stepping between them. */
export function ImageLightbox({
  images,
  start,
  onClose,
}: {
  readonly images: readonly PictureSource[];
  readonly start: number;
  readonly onClose: () => void;
}) {
  const [at, setAt] = useState(start);
  const { src, alt } = images[at] ?? images[0]!;
  // Drawn again as it is shown: the keys its place had are the dialog's.
  usePictureShown(src);
  return (
    <Lightbox
      label={alt || src}
      onClose={onClose}
      onKeyDown={(event) => {
        if (images.length < 2) return;
        const to = stepTo(event, at, images.length, "horizontal");
        if (to === undefined) return;
        event.preventDefault();
        setAt(to);
      }}
    >
      <RemotePicture key={at} src={src} alt={alt}>
        {({ onError }) => (
          <LightboxPicture src={src} alt={alt} onError={onError} />
        )}
      </RemotePicture>
      {images.length < 2 ? null : (
        <span
          className="mac-float conversation-lightbox-count"
          aria-live="polite"
        >
          {at + 1} / {images.length}
        </span>
      )}
    </Lightbox>
  );
}
