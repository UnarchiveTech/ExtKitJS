import { useMemo, useState } from "react";

interface Row {
  id: number;
  title: string;
  tag: "alpha" | "beta" | "gamma";
}

const ROWS: Row[] = Array.from({ length: 300 }, (_, i) => ({
  id: i,
  title: `Item ${i} - ${["inbox", "review", "archive", "starred"][i % 4]}`,
  tag: (["alpha", "beta", "gamma"] as const)[i % 3]!,
}));

/** A floating panel with state, a filtered list and a counter: roughly what a real content script UI does. */
export function App() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(true);
  const [picked, setPicked] = useState<number[]>([]);
  const rows = useMemo(() => ROWS.filter((r) => r.title.toLowerCase().includes(query.toLowerCase())), [query]);

  return (
    <aside className="xb-panel" data-open={open}>
      <header className="xb-head">
        <strong>Bench panel</strong>
        <span>{picked.length} selected</span>
        <button type="button" onClick={() => setOpen((o) => !o)}>
          {open ? "Hide" : "Show"}
        </button>
      </header>
      {open && (
        <>
          <input className="xb-search" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} />
          <ul className="xb-list">
            {rows.map((r) => (
              <li key={r.id} className={picked.includes(r.id) ? "xb-on" : ""}>
                <label>
                  <input
                    type="checkbox"
                    checked={picked.includes(r.id)}
                    onChange={() => setPicked((p) => (p.includes(r.id) ? p.filter((x) => x !== r.id) : [...p, r.id]))}
                  />
                  {r.title} <em className={`xb-tag xb-${r.tag}`}>{r.tag}</em>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
