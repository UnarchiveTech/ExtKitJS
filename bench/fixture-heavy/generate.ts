// Writes src/ (git-ignored): 150 small React components that use date-fns, lodash-es and zod, and an App with
// recharts, react-router and react-query. The popup and options entrypoints import the App, so both tools
// bundle a heavy, realistic dependency graph (~1 MB output). Run by the bench; safe to run again.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "src");
const N = 150;
rmSync(SRC, { recursive: true, force: true });
mkdirSync(join(SRC, "components"), { recursive: true });

for (let i = 0; i < N; i++) {
  writeFileSync(
    join(SRC, "components", `C${i}.tsx`),
    `import { useState } from "react";
import { format, addDays } from "date-fns";
import { debounce, chunk, groupBy } from "lodash-es";
import { z } from "zod";
const schema${i} = z.object({ id: z.number(), label: z.string().min(1), tags: z.array(z.string()) });
export function C${i}(props: { n: number }) {
  const [v, setV] = useState(props.n);
  const rows = chunk(Array.from({ length: 20 }, (_, k) => ({ id: k + ${i}, label: "item " + k, tags: ["a", "b"] })), 4);
  const parsed = rows.flat().map((r) => schema${i}.safeParse(r).success);
  const g = groupBy(parsed, String);
  const onClick = debounce(() => setV((x) => x + 1), 10);
  return <section className="c${i}"><h3>{format(addDays(new Date(2026, 0, 1), v), "PPP")}</h3><button onClick={onClick}>{Object.keys(g).length}</button></section>;
}
`,
  );
}

const imports = Array.from({ length: N }, (_, i) => `import { C${i} } from "./components/C${i}";`).join("\n");
const elements = Array.from({ length: N }, (_, i) => `<C${i} key={${i}} n={${i}} />`).join(",");
writeFileSync(
  join(SRC, "App.tsx"),
  `import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, Link } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, Tooltip, BarChart, Bar, PieChart, Pie, ResponsiveContainer } from "recharts";
${imports}
const qc = new QueryClient();
const data = Array.from({ length: 12 }, (_, i) => ({ name: "m" + i, v: i * 3 }));
function Home() {
  const q = useQuery({ queryKey: ["x"], queryFn: async () => data });
  return <div><ResponsiveContainer width="100%" height={120}><LineChart data={q.data ?? []}><XAxis dataKey="name" /><YAxis /><Tooltip /><Line dataKey="v" /></LineChart></ResponsiveContainer>
  <BarChart width={200} height={100} data={data}><Bar dataKey="v" /></BarChart><PieChart width={100} height={100}><Pie data={data} dataKey="v" /></PieChart></div>;
}
export function App() {
  return <QueryClientProvider client={qc}><MemoryRouter><nav><Link to="/">home</Link></nav>
  <Routes><Route path="/" element={<Home />} /><Route path="/all" element={<>{[${elements}]}</>} /></Routes></MemoryRouter></QueryClientProvider>;
}
`,
);
console.log(`wrote ${N} components and src/App.tsx`);
