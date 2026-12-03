import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BUNEXT_CLI,
  ITERATIONS,
  PLASMO_BIN,
  PLASMO_FIXTURE,
  avg,
  max,
  min,
  runBunext,
  runPlasmo,
} from "./runners";

/**
 * Real Plasmo (Parcel) vs `bunext` zero-move compat, on one untouched Plasmo
 * project (`bench/fixture-plasmo`): `plasmo build` and `bunext build` run over
 * the same files, so there is no source-layout advantage either way.
 *
 * Cold = `.plasmo` + `build` + `dist` removed before every iteration; warm = the
 * pass over the outputs just written. Samples are printed, not just averages: on
 * a busy machine Plasmo's cold build ranges from roughly 5 s to 9.5 s for this
 * fixture, so quote the range, never a single run.
 *
 * For the side-by-side table across all four frameworks, use `bench:all`.
 */

if (!existsSync(PLASMO_BIN)) {
  throw new Error(
    `Plasmo is not installed in ${PLASMO_FIXTURE}.\nRun: cd bench/fixture-plasmo && bun install`,
  );
}

const plasmoVersion = (
  JSON.parse(readFileSync(join(PLASMO_FIXTURE, "node_modules", "plasmo", "package.json"), "utf8")) as {
    version: string;
  }
).version;

const plasmo = await runPlasmo();
const bunext = await runBunext(PLASMO_FIXTURE);

const wall = (row: typeof plasmo) => row.cold.map((s) => s.wallMs);
const internal = (row: typeof plasmo) =>
  row.cold.map((s) => s.internalMs).filter((ms): ms is number => ms !== undefined);

const plasmoCold = wall(plasmo);
const bunextCold = wall(bunext);
const plasmoPack = (plasmo.pack ?? []).map((s) => s.wallMs);
const bunextPack = (bunext.pack ?? []).map((s) => s.wallMs);

const report = {
  fixture:
    "bench/fixture-plasmo (React popup + content script + css + background + shared.ts, stock Plasmo layout)",
  iterations: { cold: ITERATIONS, warm: 1 },
  bunextCli: BUNEXT_CLI.endsWith("cli.js") ? "dist/cli.js (bundled)" : "src/cli.ts (source)",
  versions: { plasmo: plasmoVersion, bun: Bun.version, node: process.versions.node },
  build: {
    cold: {
      plasmo: {
        samples: plasmoCold,
        avg: avg(plasmoCold),
        min: min(plasmoCold),
        max: max(plasmoCold),
      },
      bunext: {
        samples: bunextCold,
        avg: avg(bunextCold),
        min: min(bunextCold),
        max: max(bunextCold),
      },
      speedupRange: `${(min(plasmoCold) / max(bunextCold)).toFixed(2)}x-${(
        max(plasmoCold) / min(bunextCold)
      ).toFixed(2)}x`,
      internalMs: { plasmo: internal(plasmo), bunext: internal(bunext) },
    },
    warm: {
      plasmoMs: plasmo.warm?.wallMs,
      bunextMs: bunext.warm?.wallMs,
      speedup:
        plasmo.warm && bunext.warm
          ? `${(plasmo.warm.wallMs / bunext.warm.wallMs).toFixed(2)}x`
          : undefined,
    },
  },
  package: {
    cold: {
      plasmo: { samples: plasmoPack, avg: avg(plasmoPack) },
      bunext: { samples: bunextPack, avg: avg(bunextPack) },
      speedup:
        plasmoPack.length > 0 && bunextPack.length > 0
          ? `${(avg(plasmoPack) / avg(bunextPack)).toFixed(2)}x`
          : undefined,
    },
    plasmoZipBytes: plasmo.zipBytes,
    bunextZipBytes: bunext.zipBytes,
    bunextVsPlasmoSize:
      plasmo.zipBytes && bunext.zipBytes
        ? `${((bunext.zipBytes / plasmo.zipBytes) * 100).toFixed(1)}% of Plasmo`
        : undefined,
  },
  footprint: {
    plasmoPackages: plasmo.packages,
    bunextRuntimePackages: 3,
  },
};

console.log(JSON.stringify(report, null, 2));
