import { join } from "node:path";
import { buildExtension, zipDirectory } from "../src";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");
const ITERATIONS = 5;

const buildTimes: number[] = [];
const packTimes: number[] = [];

for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now();
  const result = await buildExtension(FIXTURE_DIR, { browser: "chrome", manifestVersion: 3 });
  const t1 = performance.now();
  await zipDirectory(result.outDir, `${result.outDir}.zip`);
  const t2 = performance.now();

  buildTimes.push(t1 - t0);
  packTimes.push(t2 - t1);
}

const avg = (arr: number[]) =>
  Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100;

console.log(
  JSON.stringify(
    {
      fixture: "examples/chrome-mv3-basic",
      iterations: ITERATIONS,
      avgBuildMs: avg(buildTimes),
      avgZipMs: avg(packTimes),
      rssMb: Math.round((process.memoryUsage.rss() / 1024 / 1024) * 100) / 100,
    },
    null,
    2,
  ),
);
