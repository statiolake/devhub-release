/**
 * The pictures attached to what the person is writing, told to main, which
 * keeps them with its words (`docs/drafts.md`): the one way of any composer's.
 *
 * Main is told of each as it is attached and as it is taken away, never which
 * there are, so a composer only now drawn takes none away. Those a message took
 * along are not told of at all: main sees them in it.
 */

import { Listeners } from "../model/listeners";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { SentImage } from "../model/conversation";
import {
  draftKey,
  newDraftPictureId,
  type DraftFor,
  type DraftPicture,
} from "../model/draft";
import { shellBridge } from "./window/bridge";

/** Where main has one draft's pictures. */
export interface PicturePlace {
  readonly get: () => Promise<readonly DraftPicture[]>;
  /** Answers why it is not kept; null: it is. */
  readonly add: (picture: DraftPicture) => Promise<string | null>;
  readonly drop: (id: string) => Promise<unknown>;
  /** Hear which it has, as a phone or a message changed them; answers the unlistening. */
  readonly heard: (listener: (ids: readonly string[]) => void) => () => void;
}

export function draftPicturePlace(of: DraftFor): PicturePlace {
  const its = draftKey(of);
  return {
    get: () => shellBridge().getDraftPictures(of),
    add: (picture) => shellBridge().addDraftPicture(of, picture),
    drop: (id) => shellBridge().dropDraftPicture(of, id),
    heard: (listener) =>
      shellBridge().onDraftPictures(({ of: went, ids }) => {
        if (draftKey(went) === its) listener(ids);
      }),
  };
}

/**
 * The attached pictures that are on this page alone, by id: main has not said
 * yet that it keeps them (undefined), or has said why it does not.
 */
export const picturesHere = new Map<string, string | undefined>();
let changes = 0;
const listeners = new Listeners<() => void>();
const subscribe = (listener: () => void) => {
  return listeners.add(listener);
};
function here(change: () => void): void {
  change();
  changes += 1;
  listeners.tell();
}

/** `pictures` are nobody's to keep any more: they went, or their draft is over. */
export function picturesOver(pictures: readonly DraftPicture[]): void {
  here(() => {
    for (const { id } of pictures) picturesHere.delete(id);
  });
}

/**
 * `pictures` as main has them now, `ids`: without those it has no more, and with
 * those only it has. One that is on this page alone stays.
 */
export async function picturesNow(
  pictures: readonly DraftPicture[],
  ids: readonly string[],
  get: PicturePlace["get"],
): Promise<(current: readonly DraftPicture[]) => readonly DraftPicture[]> {
  const has = new Set(pictures.map((one) => one.id));
  const more = ids.some((id) => !has.has(id)) ? await get() : [];
  return (current) => {
    const drawn = new Set(current.map((one) => one.id));
    return [
      ...current.filter(({ id }) => ids.includes(id) || picturesHere.has(id)),
      ...more.filter(({ id }) => !drawn.has(id)),
    ];
  };
}

/**
 * A composer's pictures: `first` as it is drawn. `remember` is told of every
 * change, for what outlives the composer on its page.
 */
export function useDraftPictures(
  place: PicturePlace,
  first: () => readonly DraftPicture[],
  failed: (error: unknown) => void,
  remember?: (pictures: readonly DraftPicture[]) => void,
) {
  const [pictures, setPictures] = useState(first);
  const latest = useRef({ place, pictures, failed, remember });
  useLayoutEffect(() => {
    latest.current = { place, pictures, failed, remember };
  });
  const change = useCallback(
    (
      update: (current: readonly DraftPicture[]) => readonly DraftPicture[],
    ): void => {
      const next = update(latest.current.pictures);
      latest.current.pictures = next;
      latest.current.remember?.(next);
      setPictures(next);
    },
    [],
  );
  /** Main is asked to keep each. */
  const keep = useCallback((given: readonly DraftPicture[]) => {
    for (const picture of given) {
      // One asked for again says why it was not kept until it is.
      if (!picturesHere.has(picture.id))
        here(() => picturesHere.set(picture.id, undefined));
      latest.current.place.add(picture).then((why) => {
        // Taken away, or gone with a message, meanwhile.
        if (!picturesHere.has(picture.id)) return;
        here(() => {
          if (why === null) picturesHere.delete(picture.id);
          else picturesHere.set(picture.id, why);
        });
      }, latest.current.failed);
    }
  }, []);
  /** The person attached these. */
  const add = useCallback(
    (images: readonly SentImage[], ahead = false) => {
      const given = images.map((image) => ({ id: newDraftPictureId(), image }));
      change((current) =>
        ahead ? [...given, ...current] : [...current, ...given],
      );
      keep(given);
    },
    [change, keep],
  );
  /** These, which have been attached before, come back ahead of what is. */
  const bring = useCallback(
    (given: readonly DraftPicture[]) => {
      change((current) => {
        const back = new Set(given.map((one) => one.id));
        return [...given, ...current.filter((one) => !back.has(one.id))];
      });
      keep(given.filter((one) => picturesHere.has(one.id)));
    },
    [change, keep],
  );
  const remove = useCallback(
    (image: SentImage) => {
      const gone = latest.current.pictures.filter((one) => one.image === image);
      change((current) => current.filter((one) => !gone.includes(one)));
      picturesOver(gone);
      void Promise.all(
        gone.map(({ id }) => latest.current.place.drop(id)),
      ).then(
        // Those main had no room for may have it now.
        () =>
          keep(
            latest.current.pictures.filter(
              ({ id }) => picturesHere.get(id) !== undefined,
            ),
          ),
        latest.current.failed,
      );
    },
    [change, keep],
  );
  const heard = place.heard;
  useEffect(
    () =>
      heard((ids) => {
        void picturesNow(
          latest.current.pictures,
          ids,
          latest.current.place.get,
        ).then(change, latest.current.failed);
      }),
    [heard, change],
  );
  useSyncExternalStore(subscribe, () => changes);
  const images = useMemo(() => pictures.map((one) => one.image), [pictures]);
  /** What is said of those main does not keep. */
  const notKept = pictures.flatMap(({ id, image }) => {
    const why = picturesHere.get(id);
    return why === undefined
      ? []
      : [
          `「${image.label}」は下書きと一緒に残せません。このまま送れますが、この入力欄を閉じると消えます。${why}`,
        ];
  });
  return { pictures, images, notKept, change, add, bring, remove };
}
