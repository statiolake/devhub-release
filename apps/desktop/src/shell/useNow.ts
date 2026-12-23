import { useEffect, useState } from "react";

/**
 * The time now, for words that go by it (an age, a reset still ahead): read
 * again every `every` ms while `running`, and at once as that begins, so
 * nothing drawn from it stays true past its time.
 */
export function useNow(every: number, running = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every, running]);
  return now;
}
