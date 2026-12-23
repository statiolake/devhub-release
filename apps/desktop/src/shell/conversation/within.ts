/** `what` settled, or `ms` gone by. */
export function settledWithin(
  what: Promise<unknown>,
  ms: number,
): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const settled = () => {
      clearTimeout(timer);
      resolve();
    };
    what.then(settled, settled);
  });
}
