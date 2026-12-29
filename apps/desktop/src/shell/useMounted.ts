import { useEffect, useRef, type RefObject } from "react";

/**
 * Whether who asked is still on the page, for what comes back later: an answer
 * to one that is gone has no one there to be told.
 */
export function useMounted(): RefObject<boolean> {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
