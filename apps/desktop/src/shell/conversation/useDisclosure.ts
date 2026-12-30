import { useState, type SyntheticEvent } from "react";

/**
 * A `<details>` open or closed by `openByDefault` until the person toggles it;
 * from then on their choice stands.
 */
export function useDisclosure(openByDefault: boolean) {
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  const open = chosen ?? openByDefault;
  return {
    open,
    onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => {
      const now = event.currentTarget.open;
      if (now !== open) setChosen(now);
    },
  };
}
