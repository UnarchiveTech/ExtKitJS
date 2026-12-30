import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { MIN_SPEEDUP, evaluateGates, parseRun, renderHistory, renderSummary, speedups, type CiRun } from "../bench/ci-lib";
import { publish } from "../bench/ci";
import { saveResults, summarize, installedVersion } from "../bench/runners";

const TMP = join(import.meta.dir, ".tmp-bench-ci");
beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  delete process.env.BENCH_RESULTS_DIR;
});

const row = (framework: string, median: number) => ({
  framework,
  fixture: "f",
  coldMs: { samples: [median], avg: median, min: median, max: median, median },
  packages: 1,
});

function goodRun(over: Partial<CiRun> = {}): CiRun {
  return {
    meta: { date: "2026-12-22", sha: "abcdef1234567", bun: "1.5.0", iterations: 5, runner: { os: "linux", arch: "x64", cpu: "Test CPU", cpus: 4 } },
    compareAll: {
      versions: { wxt: "0.21.5", plasmo: undefined as unknown as string },
      results: [row("WXT", 500), row("Extension.js", 700), row("Plasmo", 1500), row("extkit (WXT fixture)", 60), row("extkit (Plasmo fixture)", 80)],
    },
    frameworks: {
      results: [row("CRXJS (Vite)", 260), row("vite-plugin-web-extension", 740), row("Bedframe", 170), row("ExtKit (crxjs)", 60), row("ExtKit (webext)", 60)],
    },
    toolbox: {
      versions: { "webextension-toolbox": "7.1.1", webpack: "5.105.4" },
      results: [row("webextension-toolbox", 900), row("webextension-toolbox, no source maps", 880), row("extkit build", 70), row("extkit pack (build + zip)", 72)],
    },
    caseStudies: {
      results: [
        { id: "wxt/react", original: { coldMs: [660, 670, 700] }, extkit: { coldMs: [70, 72, 80] }, manifest: { permissionsEqual: true, matchesEqual: true } },
        { id: "vite-web-extension/vue-ts", original: { coldMs: [], error: "x" }, extkit: { coldMs: [110] } },
      ],
    },
    devSave: {
      fixture: "heavy",
      saveToRebuilt: { component: { medianMs: 130, minMs: 110, maxMs: 150 }, contentScript: { medianMs: 140, minMs: 130, maxMs: 150 } },
      rebuildInternal: { component: { medianMs: 55 }, contentScript: { medianMs: 70 } },
    },
    ...over,
  };
}

describe("gates", () => {
  test("a healthy run passes, and every pair is measured", () => {
    const run = goodRun();
    expect(evaluateGates(run)).toEqual([]);
    const { found, missing } = speedups(run);
    expect(missing).toEqual([]);
    const byRival = Object.fromEntries(found.map((s) => [s.rival, s.speedup]));
    expect(byRival["WXT"]).toBeCloseTo(500 / 60);
    expect(byRival["Extension.js"]).toBeCloseTo(700 / 60); // compared with extkit on the WXT fixture
    expect(byRival["Plasmo"]).toBeCloseTo(1500 / 80); // and Plasmo with extkit on the Plasmo fixture
    expect(byRival["Bedframe"]).toBeCloseTo(170 / 60);
    // the toolbox zips on every build, so it is compared with `extkit pack`, not with `extkit build`
    expect(byRival["webextension-toolbox"]).toBeCloseTo(900 / 72);
    expect(byRival["wxt/react"]).toBeCloseTo(median3([660, 670, 700]) / median3([70, 72, 80]));
    // A starter whose own tool fails has no "before", so it is not a speed-up.
    expect(found.some((s) => s.rival === "vite-web-extension/vue-ts")).toBe(false);
  });

  test("slower than the floor, not measured, a build that fails and changed permissions each fail with a clear message", () => {
    const slow = goodRun();
    slow.compareAll!.results[3] = row("extkit (WXT fixture)", 400);
    const failures = evaluateGates(slow);
    expect(failures).toHaveLength(1); // Extension.js is also compared with that row, at 1.75x, so it still passes
    expect(failures[0]).toContain("only 1.25x faster than WXT");
    expect(failures[0]).toContain(`floor is ${MIN_SPEEDUP}x`);

    const missing = goodRun();
    missing.frameworks = { results: missing.frameworks!.results.filter((r) => r.framework !== "Bedframe") };
    expect(evaluateGates(missing)).toEqual(["frameworks: Bedframe was not measured"]);
    expect(evaluateGates(goodRun({ compareAll: undefined })).length).toBe(3);
    expect(evaluateGates(goodRun({ toolbox: undefined }))).toEqual(["toolbox: webextension-toolbox was not measured"]);
    const noPack = goodRun();
    noPack.toolbox = { results: noPack.toolbox!.results.filter((r) => r.framework !== "extkit pack (build + zip)") };
    expect(evaluateGates(noPack)).toEqual(["toolbox: extkit pack (build + zip) was not measured"]);
    const slowToolbox = goodRun();
    slowToolbox.toolbox!.results[3] = row("extkit pack (build + zip)", 700);
    expect(evaluateGates(slowToolbox)).toHaveLength(1);
    expect(evaluateGates(slowToolbox)[0]).toContain("only 1.29x faster than webextension-toolbox");
    expect(evaluateGates(goodRun({ caseStudies: { results: [] } }))).toEqual(["case-studies: no results"]);

    const broken = goodRun();
    broken.caseStudies!.results[0]!.extkit = { coldMs: [], error: "boom" };
    expect(evaluateGates(broken)).toEqual(["case-studies: wxt/react does not build with extkit after migration"]);

    const perms = goodRun();
    perms.caseStudies!.results[0]!.manifest = { permissionsEqual: false, matchesEqual: true };
    expect(evaluateGates(perms)[0]).toContain("different permissions");
    const matches = goodRun();
    matches.caseStudies!.results[0]!.manifest = { permissionsEqual: true, matchesEqual: false };
    expect(evaluateGates(matches)[0]).toContain("different permissions or content-script matches");
  });

  test("a speed-up exactly at the floor passes", () => {
    const run = goodRun();
    run.compareAll!.results[3] = row("extkit (WXT fixture)", 500 / MIN_SPEEDUP);
    run.compareAll!.results[1] = row("Extension.js", 500);
    expect(evaluateGates(run)).toEqual([]);
  });
});

const median3 = (v: number[]) => [...v].sort((a, b) => a - b)[1]!;

describe("reports", () => {
  test("summary names the machine, versions, gate result and each table", () => {
    const text = renderSummary(goodRun(), []);
    expect(text).toContain("# Benchmarks 2026-12-22");
    expect(text).toContain("linux x64, 4 x Test CPU. Bun 1.5.0. Commit `abcdef1`. Median of 5 cold builds");
    expect(text).toContain("wxt 0.21.5");
    expect(text).toContain("webextension-toolbox 7.1.1");
    expect(text).toContain("## toolbox");
    expect(text).toContain("| webextension-toolbox | 900 | 72 | 12.5x |");
    expect(text).toContain("plasmo not installed");
    expect(text).toContain("All gates passed");
    expect(text).toContain("| WXT | 500 | 60 | 8.3x |");
    expect(text).toContain("## frameworks");
    expect(text).toContain("## case-studies");
    expect(text).toContain("| wxt/react | 670 | 72 | 9.3x |");
  });

  test("a failed gate is listed, and text from outside cannot break the Markdown table", () => {
    const run = goodRun();
    run.compareAll!.results[0] = row("WXT|`x", 500);
    run.meta.runner.cpu = "a|b`c";
    const text = renderSummary(run, ["compare-all: bad | thing `x`"]);
    expect(text).toContain("**1 gate failed**");
    expect(text).toContain("- compare-all: bad ' thing 'x'");
    expect(text).toContain("4 x abc.");
    expect(text).not.toContain("a|b");
  });

  test("history is newest first, with a cell per tool and the gate result", () => {
    const old = goodRun();
    old.meta.date = "2026-12-01";
    old.meta.sha = "1111111aaaa";
    const failed = goodRun();
    failed.meta.date = "2026-12-15";
    failed.meta.sha = "2222222bbbb";
    failed.compareAll!.results[3] = row("extkit (WXT fixture)", 450);
    const text = renderHistory([old, goodRun(), failed]);
    const dataRows = text.split("\n").filter((l) => l.startsWith("| 2026"));
    expect(dataRows.map((l) => l.slice(2, 12))).toEqual(["2026-12-22", "2026-12-15", "2026-12-01"]);
    expect(dataRows[0]).toContain("| 8.3x | 11.7x | 18.8x |");
    expect(dataRows[0]).toContain("| 12.5x |"); // webextension-toolbox, between Bedframe and the case studies
    expect(text).toContain("| Bedframe | webextension-toolbox | Case studies (median) | Gates |");
    expect(dataRows[0]).toContain("passed");
    expect(dataRows[1]).toContain("1 failed");
    expect(renderHistory([])).toContain("| Date | Commit |");
  });
});

describe("parseRun", () => {
  test("accepts a real run and rejects malformed ones", () => {
    expect(parseRun(JSON.parse(JSON.stringify(goodRun()))).meta.sha).toBe("abcdef1234567");
    const bad = (mutate: (r: Record<string, any>) => void) => {
      const r = JSON.parse(JSON.stringify(goodRun()));
      mutate(r);
      return () => parseRun(r);
    };
    expect(() => parseRun(null)).toThrow("no meta");
    expect(bad((r) => (r.meta.date = "tomorrow"))).toThrow("malformed meta");
    expect(bad((r) => (r.meta.sha = "../../etc"))).toThrow("malformed meta");
    expect(bad((r) => (r.meta.iterations = "5"))).toThrow("malformed meta");
    expect(bad((r) => (r.meta.runner = null))).toThrow("malformed meta");
    expect(bad((r) => (r.compareAll = 3))).toThrow("compareAll: not a benchmark result");
    expect(bad((r) => (r.toolbox = 3))).toThrow("toolbox: not a benchmark result");
    expect(bad((r) => (r.toolbox.results[0].coldMs.median = "fast"))).toThrow("a result row is malformed");
    expect(parseRun(JSON.parse(JSON.stringify(goodRun()))).toolbox?.versions?.["webextension-toolbox"]).toBe("7.1.1");
    expect(bad((r) => (r.compareAll.results[0].coldMs.median = "fast"))).toThrow("a result row is malformed");
    expect(bad((r) => (r.caseStudies = []))).toThrow("caseStudies: not a result");
    expect(bad((r) => (r.caseStudies.results[0] = {}))).toThrow("an entry is malformed");
    expect(parseRun({ meta: goodRun().meta }).compareAll).toBeUndefined();
  });
});

describe("harness helpers", () => {
  test("summarize keeps the numbers, with a median", () => {
    const [s] = summarize([
      { framework: "X", fixture: "f", cold: [{ wallMs: 30 }, { wallMs: 10 }, { wallMs: 20 }, { wallMs: 40 }], warm: { wallMs: 5 }, pack: [{ wallMs: 7 }], zipBytes: 9, packages: 3 },
    ]);
    expect(s!.coldMs).toEqual({ samples: [30, 10, 20, 40], avg: 25, min: 10, max: 40, median: 25 });
    expect(s!.warmMs).toBe(5);
    expect(s!.packMs).toEqual([7]);
    expect(s!.zipBytes).toBe(9);
  });

  test("saveResults writes only when BENCH_RESULTS_DIR is set; installedVersion reads a version or nothing", async () => {
    delete process.env.BENCH_RESULTS_DIR;
    await saveResults("nope", { a: 1 });
    expect(await Bun.file(join(TMP, "res", "nope.json")).exists()).toBe(false);
    process.env.BENCH_RESULTS_DIR = join(TMP, "res");
    await saveResults("yes", { a: 1 });
    expect(JSON.parse(await readFile(join(TMP, "res", "yes.json"), "utf8"))).toEqual({ a: 1 });
    await Bun.write(join(TMP, "pkg.json"), JSON.stringify({ version: "1.2.3" }));
    expect(installedVersion(join(TMP, "pkg.json"))).toBe("1.2.3");
    expect(installedVersion(join(TMP, "none.json"))).toBeUndefined();
  });
});

describe("publish", () => {
  test("adds the run, latest, a summary and the history, and keeps earlier runs", async () => {
    const incoming = join(TMP, "incoming");
    const branch = join(TMP, "branch");
    await mkdir(incoming, { recursive: true });
    await mkdir(branch, { recursive: true });
    const first = goodRun();
    first.meta.date = "2026-12-01";
    first.meta.sha = "1111111aaaa";
    await Bun.write(join(incoming, "run.json"), JSON.stringify(first));
    await publish(incoming, branch);
    await Bun.write(join(incoming, "run.json"), JSON.stringify(goodRun()));
    await publish(incoming, branch);
    await publish(incoming, branch); // the same run again changes nothing

    expect(JSON.parse(await readFile(join(branch, "results", "latest.json"), "utf8")).meta.date).toBe("2026-12-22");
    expect(await Bun.file(join(branch, "results", "2026-12-01-1111111.json")).exists()).toBe(true);
    expect(await Bun.file(join(branch, "results", "2026-12-22-abcdef1.json")).exists()).toBe(true);
    const history = await readFile(join(branch, "HISTORY.md"), "utf8");
    expect(history.split("\n").filter((l) => l.startsWith("| 2026"))).toHaveLength(2);
    expect(await readFile(join(branch, "latest.md"), "utf8")).toContain("# Benchmarks 2026-12-22");
  });

  test("refuses a run file that is not a benchmark result", async () => {
    const incoming = join(TMP, "bad-incoming");
    await mkdir(incoming, { recursive: true });
    await Bun.write(join(incoming, "run.json"), JSON.stringify({ meta: { sha: "../x" } }));
    const err = await publish(incoming, join(TMP, "branch2")).then(() => "", (e: Error) => e.message);
    expect(err).toContain("malformed meta");
    expect(await Bun.file(join(TMP, "branch2", "results", "latest.json")).exists()).toBe(false);
  });
});

describe("benchmarks workflow", () => {
  const path = join(import.meta.dir, "..", ".github", "workflows", "benchmarks.yml");

  test("runs on a schedule or by hand, never on pull requests, and every action is pinned by SHA", async () => {
    const text = await readFile(path, "utf8");
    const wf = Bun.YAML.parse(text) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, any> };
    expect(Object.keys(wf.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    for (const line of text.split("\n").filter((l) => /\buses:/.test(l))) {
      expect(line).toMatch(/uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
    expect(text).toContain('bun-version: "1.5.0"');
  });

  test("the job that runs other tools' code cannot write, and only the publish job holds a write token", async () => {
    const wf = Bun.YAML.parse(await readFile(path, "utf8")) as { permissions: Record<string, string>; jobs: Record<string, any> };
    expect(wf.permissions).toEqual({ contents: "read" });
    expect(wf.jobs.bench.permissions).toBeUndefined(); // inherits read-only
    expect(wf.jobs.bench.steps[0].with["persist-credentials"]).toBe(false);
    expect(wf.jobs.publish.permissions).toEqual({ contents: "write" });
    // The publish job runs the default branch's scripts, not what the bench job produced.
    expect(wf.jobs.publish.steps[0].with.ref).toBe("main");
    const run = JSON.stringify(wf.jobs.bench.steps);
    expect(run).toContain("bench/ci.ts run");
  });

  test("every script the workflow runs exists", async () => {
    const text = await readFile(path, "utf8");
    for (const m of text.matchAll(/bun (?:run )?(bench\/[\w.-]+\.ts)/g)) {
      expect(await Bun.file(join(import.meta.dir, "..", m[1]!)).exists()).toBe(true);
    }
    const pkg = JSON.parse(await readFile(join(import.meta.dir, "..", "package.json"), "utf8"));
    expect(pkg.scripts["bench:ci"]).toContain("bench/ci.ts");
  });
});

describe("dev-save gate", () => {
  test("a slow save fails the run and a missing measurement is named", () => {
    const slow = goodRun({ devSave: { fixture: "f", saveToRebuilt: { contentScript: { medianMs: 1700, minMs: 1600, maxMs: 1800 } } } });
    expect(evaluateGates(slow)).toEqual(["dev-save: saving a contentScript takes 1700 ms to rebuild; the ceiling is 300 ms"]);
    expect(evaluateGates(goodRun({ devSave: undefined }))).toEqual(["dev-save: not measured"]);
  });

  test("the summary shows the table, and a malformed result is rejected", () => {
    const run = goodRun();
    const text = renderSummary(run, evaluateGates(run));
    expect(text).toContain("## dev-save");
    expect(text).toContain("| contentScript | 140 | 130 | 150 | 70 |");
    expect(() => parseRun({ ...JSON.parse(JSON.stringify(run)), devSave: { fixture: "f", saveToRebuilt: { a: { medianMs: "x" } } } })).toThrow("malformed");
    expect(parseRun(JSON.parse(JSON.stringify(run))).devSave?.saveToRebuilt["component"]?.medianMs).toBe(130);
  });
});

describe("case studies in dev mode", () => {
  const withDev = (dev: NonNullable<NonNullable<CiRun["caseStudies"]>["results"][number]["dev"]>) => {
    const run = goodRun();
    run.caseStudies!.results[0] = { ...run.caseStudies!.results[0]!, dev };
    return run;
  };
  test("a project that cannot be built the way dev builds it, or whose manifest changes on a save, fails the run", () => {
    expect(evaluateGates(withDev({ ok: true, firstMs: 80, rebuildMs: 20, manifestStable: true }))).toEqual([]);
    expect(evaluateGates(withDev({ ok: false, error: "Multiple files share the same output path" }))).toEqual([
      "case-studies: wxt/react does not build the way extkit dev builds it",
    ]);
    expect(evaluateGates(withDev({ ok: true, manifestStable: false }))).toEqual([
      "case-studies: wxt/react gets a different manifest when one saved file is rebuilt",
    ]);
  });
});
