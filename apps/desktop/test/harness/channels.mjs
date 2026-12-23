/**
 * What a suite's stand-in preload crosses on, by the names it spells: each
 * member of the families given (`src/ipc/calls.ts`), by its channel. The
 * stand-in is a sandboxed preload, which can load nothing, so its main
 * answers it with this as it starts. `scripts/suite_channels_test.py` holds
 * each name it spells to what its main gives here.
 */
export const channelsOf = (...families) =>
  Object.fromEntries(
    families.flatMap((family) =>
      Object.entries(family).map(([name, { channel }]) => [name, channel]),
    ),
  );
