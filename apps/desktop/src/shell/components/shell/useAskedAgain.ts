import { useCallback, useState } from "react";

/** How a sheet's question stands. */
interface Asked {
  readonly attempt: number;
  /** Why it is asked again, or what is wrong with what is typed. */
  readonly problem?: string | undefined;
  readonly typed?: string | undefined;
}

/**
 * A sheet's question asked again once what was answered came to nothing, with
 * why. A sheet is set up once, when it mounts, and stops listening the moment
 * it is answered: asking again is mounting it anew, under `attempt` as its
 * key, with what was `typed` still in the field.
 */
export function useAskedAgain(): Asked & {
  /** What was answered came to nothing: `problem`. */
  readonly askAgain: (problem: string, typed?: string) => void;
  /** Says `problem` (none: takes it back) under the question that stands. */
  readonly say: (problem: string | undefined) => void;
} {
  const [asked, setAsked] = useState<Asked>({ attempt: 0 });
  const askAgain = useCallback((problem: string, typed?: string) => {
    setAsked((was) => ({ attempt: was.attempt + 1, problem, typed }));
  }, []);
  const say = useCallback((problem: string | undefined) => {
    setAsked((was) => ({ ...was, problem }));
  }, []);
  return { ...asked, askAgain, say };
}
