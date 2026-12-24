// src/App.tsx
import React, { useEffect, useMemo, useRef, useState } from "react";

/* ===================== Safe formatters ===================== */
const isFiniteNum = (x: any): x is number =>
  typeof x === "number" && Number.isFinite(x);

const coerceNum = (x: any): number => {
  if (isFiniteNum(x)) return x;
  const n = Number(x);
  return Number.isFinite(n) ? n : NaN;
};

/** Format number with d decimals; returns "—" if not numeric */
export const fmt = (x: any, d = 2): string => {
  const n = coerceNum(x);
  return Number.isFinite(n) ? n.toFixed(d) : "—";
};

/** Like fmt() but returns "—" for 0 as well (useful for missing NBBO/IV) */
const fmtOrDashIfZero = (x: any, d = 2): string => {
  const n = coerceNum(x);
  if (!Number.isFinite(n) || n === 0) return "—";
  return n.toFixed(d);
};

/** Format IV as percent; accepts 0–1 or 0–100 styles; dash for <= 0 */
export const fmtIvPct = (iv: any): string => {
  const n = Number(iv);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const pctRaw = n > 1.5 ? n : n * 100;
  const pct = Math.min(pctRaw, 300); // safety cap
  return `${Math.round(pct)}%`;
};

/** “x time ago” for timestamps; returns "—" if invalid */
export const tsAgo = (ts: any): string => {
  const t = coerceNum(ts);
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  if (diff < 1500) return "now";
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
};

/* ===================== Types ===================== */
type EquityTick = {
  symbol: string;
  last?: number | null;
  bid?: number | null;
  ask?: number | null;
  iv?: number | null;
  ts?: number;
};

type EquityPayload = EquityTick[] | { rows?: EquityTick[]; es_spx_basis?: number | null };

type OptionRow = {
  underlying: string;
  expiration: string;
  strike: number;
  right: "C" | "P";
  last?: number | null;
  bid?: number | null;
  ask?: number | null;
  ts?: number;
};

type FlowBase = {
  ul: string;
  right: "CALL" | "PUT";
  strike: number;
  expiry: string;
  side: "BUY" | "SELL" | "UNKNOWN";
  qty: number;
  price: number;
  notional?: number;
  prints?: number;
  venue?: string;
  ts: number;
};
type Sweep = FlowBase & { kind?: "SWEEP" };
type Block = FlowBase & { kind?: "BLOCK" };

type Watchlist = {
  equities: string[];
  options: { underlying: string; expiration: string; strike: number; right: "C" | "P" }[];
};

type Headline = {
  type: "SWEEP" | "BLOCK" | "PRINT";
  ul: string;
  right?: "C" | "P" | "CALL" | "PUT";
  strike?: number;
  expiry?: string;
  side?: "BUY" | "SELL" | "UNKNOWN";
  notional: number;
  ts: number;
};

/* ===================== Config ===================== */
const API_BASE = import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:8080";
const WS_URL = import.meta.env.VITE_WS_URL ?? "ws://127.0.0.1:8080/ws";

/* ===================== Helpers ===================== */
const notionalOf = (m: { notional?: number; qty?: number; price?: number }) =>
  Math.round(m.notional ?? ((m.qty || 0) * (m.price || 0) * 100));

/** Accept only legit ticker-y strings, drop commas/garbage, dedupe */
const TICKER_OK = /^[A-Z0-9][A-Z0-9.\-_/]{0,9}$/; // 1–10 chars, starts alnum
const uniq = <T,>(arr: T[]) => Array.from(new Set(arr));

const parseSymbolsList = (v: unknown): string[] => {
  const arr = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\s,;|]+/) : [];
  return uniq(
    arr
      .map((s) => s.trim().toUpperCase())
      .filter((s) => TICKER_OK.test(s))
  );
};

const normalizeWatchlist = (raw: any): Watchlist => ({
  equities: parseSymbolsList(raw?.equities),
  options: Array.isArray(raw?.options) ? raw.options : [],
});

/** Normalize symbols to a consistent key: '/ES' -> 'ES' */
const normalizeSymbol = (s: string) => s?.toUpperCase().replace(/^\//, "") ?? s;

/** marketFmt: symbol-aware formatting for prices (SPX/ES get more precision, very large prices get 1–2 dp) */
const marketFmt = {
  price(sym: string, x: any): string {
    const n = coerceNum(x);
    if (!Number.isFinite(n)) return "—";
    const s = normalizeSymbol(sym);
    const special = s === "SPX" || s === "ES";
    const d = special ? 2 : n >= 1000 ? 1 : 2;
    return n.toFixed(d);
  },
  nbbo(x: any): string {
    return fmtOrDashIfZero(x, 2);
  },
  iv(iv: any): string {
    return fmtIvPct(iv);
  },
};

const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (x: number) => nf0.format(Math.max(0, Math.round(x || 0)));
const fmtMoneyCompact = (n: number) => {
  const x = Math.max(0, Math.round(n || 0));
  if (x >= 1_000_000) return "$" + (x / 1_000_000).toFixed(1) + "m";
  return "$" + nf0.format(x);
};

const rightShort = (r: "CALL" | "PUT") => (r === "CALL" ? "C" : "P");
const sideColor = (s: string) =>
  s === "BUY" ? "bg-green-50 text-green-700 border-green-200"
  : s === "SELL" ? "bg-red-50 text-red-700 border-red-200"
  : "bg-gray-50 text-gray-700 border-gray-200";

/* ====== Rolling store + de-dupe for sweeps/blocks (UI-level safety) ====== */
type FlowAny = Sweep | Block;
const FLOW_MAX = 1200; // hard cap kept in memory

const flowKey = (m: FlowAny) =>
  // good uniqueness w/o being too strict; include ts and qty/price to avoid merges of distinct prints
  [m.ul, m.right, m.strike, m.expiry, m.side, m.ts, m.qty, Math.round((m.price || 0) * 10000)].join("|");

/** Merge incoming rows with previous store, drop dupes, keep newest first, cap length */
function mergeFlow(prev: FlowAny[], incoming: FlowAny[], cap = FLOW_MAX): FlowAny[] {
  if (!incoming?.length && !prev?.length) return [];
  const map = new Map<string, FlowAny>();
  // keep newest precedence — insert prev first, then incoming overrides
  for (const r of prev) map.set(flowKey(r), r);
  for (const r of incoming) map.set(flowKey(r), r);
  const rows = Array.from(map.values());
  rows.sort((a, b) => (b.ts - a.ts) || (b.notional ?? notionalOf(b)) - (a.notional ?? notionalOf(a)));
  return rows.slice(0, cap);
}

/* ===================== Presentational: Headlines Bar ===================== */
function HeadlinesBar({ items }: { items: Headline[] }) {
  const fmtK = (n: number) => {
    if (n >= 1_000_000) return "$" + (n / 1_000_000).toFixed(1) + "m";
    return "$" + (n / 1000).toFixed(0) + "k";
  };
  const tag = (h: Headline) => {
    const r = h.right ? (h.right === "CALL" || h.right === "PUT" ? rightShort(h.right) : h.right) : "";
    const leg = h.strike && r ? ` ${r}${h.strike}` : "";
    const side = h.side && h.side !== "UNKNOWN" ? ` ${h.side}` : "";
    return `${h.type} ${h.ul}${leg}${side} · ${fmtK(h.notional)}`;
  };

  return (
    <div className="border-b bg-gray-50 px-3 py-2">
      <div className="overflow-x-auto whitespace-nowrap">
        {items.length === 0 ? (
          <span className="text-xs text-gray-500">Headlines: waiting…</span>
        ) : (
          items.map((h, i) => (
            <span
              key={`${h.ts}:${i}`}
              className="inline-block text-sm font-semibold mr-3 px-2 py-0.5 rounded bg-white border"
              title={`${new Date(h.ts).toLocaleTimeString()} · ${h.type}`}
            >
              {tag(h)}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

/* ===================== App ===================== */
export default function App() {
  const wsRef = useRef<WebSocket | null>(null);

  // Filters (start permissive so demo data shows)
  const [minNotional, setMinNotional] = useState<number>(0);
  const [minQty, setMinQty] = useState<number>(1);

  const [wsState, setWsState] = useState<"idle" | "connecting" | "open" | "closed" | "error">("idle");
  const [equity, setEquity] = useState<Record<string, EquityTick>>({});
  const [options, setOptions] = useState<OptionRow[]>([]);
  const [sweeps, setSweeps] = useState<Sweep[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [wl, setWl] = useState<Watchlist>({ equities: [], options: [] });
  const [err, setErr] = useState<string | undefined>();
  const [basis, setBasis] = useState<number | null>(null); // ES–SPX basis if server sends it

  // Headlines (top-N, deduped, same WS)
  const [headlines, setHeadlines] = useState<Headline[]>([]);
  const HEADLINE_WINDOW_MS = 60_000;
  const HEADLINE_TOP_N = 12;
  const headlineKey = (h: Headline) =>
    [h.type, h.ul, h.right?.[0] ?? "", h.strike ?? "", h.expiry ?? "", h.side ?? ""].join("|");

  // --- WS connect ---
  useEffect(() => {
    let stopped = false;
    let retry = 0;

    const connect = () => {
      if (stopped) return;
      setWsState("connecting");
      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsState("open");
        retry = 0;
      };
      ws.onclose = () => {
        setWsState("closed");
        if (!stopped) {
          const backoff = Math.min(1000 * Math.pow(2, retry++), 10000);
          setTimeout(connect, backoff);
        }
      };
      ws.onerror = () => setWsState("error");

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);

          switch (msg.topic) {
            case "equity_ts": {
              const payload = msg.data as EquityPayload;

              const arr: EquityTick[] = Array.isArray(payload)
                ? payload
                : Array.isArray(payload?.rows)
                ? payload.rows!
                : [];

              const maybeBasis = Array.isArray(payload) ? null : (payload as any)?.es_spx_basis ?? null;
              setBasis(
                typeof maybeBasis === "number" && Number.isFinite(maybeBasis) ? maybeBasis : null
              );

              if (!arr.length) break;

              setEquity((prev) => {
                const next = { ...prev };
                for (const t of arr) {
                  const sym = normalizeSymbol(t.symbol);
                  next[sym] = { ...t, symbol: sym };
                }
                return next;
              });
              break;
            }
            case "basis": {
              const { es_spx_basis } = msg.data || {};
              setBasis(es_spx_basis ?? null);
              break;
            }
            case "options_ts": {
              setOptions(msg.data as OptionRow[]);
              break;
            }
            case "sweeps": {
              const incoming = (msg.data as Sweep[]).map((r) => ({ ...r, kind: "SWEEP" as const }));
              setSweeps((prev) => mergeFlow(prev, incoming, FLOW_MAX) as Sweep[]);
              break;
            }
            case "blocks": {
              const incoming = (msg.data as Block[]).map((r) => ({ ...r, kind: "BLOCK" as const }));
              setBlocks((prev) => mergeFlow(prev, incoming, FLOW_MAX) as Block[]);
              break;
            }
            case "headlines": {
              const batch: Headline[] = Array.isArray(msg.data) ? msg.data : [];
              if (!batch.length) break;

              setHeadlines((prev) => {
                const now = Date.now();
                const recent = prev.filter((p) => now - p.ts <= HEADLINE_WINDOW_MS);

                const byKey = new Map<string, Headline>();
                for (const h of [...recent, ...batch]) {
                  const k = headlineKey(h);
                  const cur = byKey.get(k);
                  if (!cur || h.notional > cur.notional || (h.notional === cur.notional && h.ts > cur.ts)) {
                    byKey.set(k, h);
                  }
                }

                return Array.from(byKey.values())
                  .sort((a, b) => (b.notional - a.notional) || (b.ts - a.ts))
                  .slice(0, HEADLINE_TOP_N);
              });
              break;
            }
            case "watchlist": {
              setWl(normalizeWatchlist(msg.data));
              break;
            }
            default:
              break;
          }
        } catch (e: any) {
          setErr(String(e?.message ?? e));
        }
      };
    };

    connect();
    return () => {
      stopped = true;
      wsRef.current?.close();
    };
  }, []);

  // --- Derived views ---
  const equityRows = useMemo(
    () => Object.values(equity).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    [equity]
  );

  const optGrouped = useMemo(() => {
    const m = new Map<string, OptionRow[]>();
    for (const r of options) {
      const k = `${r.underlying}:${r.expiration}`;
      const arr = m.get(k) ?? [];
      arr.push(r);
      m.set(k, arr);
    }
    return Array.from(m.entries()).map(([k, rows]) => ({
      key: k,
      rows: rows.sort((a, b) => a.strike - b.strike),
    }));
  }, [options]);

  // filter + sort (newest first)
  const filteredSweeps = useMemo(() => {
    const rows = sweeps.filter((m) => notionalOf(m) >= minNotional && (m.qty || 0) >= minQty);
    rows.sort((a, b) => b.ts - a.ts);
    return rows;
  }, [sweeps, minNotional, minQty]);

  const filteredBlocks = useMemo(() => {
    const rows = blocks.filter((m) => notionalOf(m) >= minNotional && (m.qty || 0) >= minQty);
    rows.sort((a, b) => b.ts - a.ts);
    return rows;
  }, [blocks, minNotional, minQty]);

  // --- REST actions (watchlist) ---
  async function addEquity(sym: string) {
    try {
      const cleaned = parseSymbolsList(sym).at(0);
      if (!cleaned) return;
      const res = await fetch(`${API_BASE}/watchlist/equities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: cleaned }),
      });
      if (!res.ok) throw new Error(`POST /watchlist/equities ${res.status}`);
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    }
  }
  async function delEquity(sym: string) {
    try {
      const res = await fetch(`${API_BASE}/watchlist/equities/${encodeURIComponent(sym)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`DELETE /watchlist/equities ${res.status}`);
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    }
  }

  // --- Local input state ---
  const [newSym, setNewSym] = useState("");

  return (
    <>
      {/* Header */}
      <div className="p-4 border-b flex items-center gap-3">
        <div className="text-xl font-bold">TradeFlash Lite</div>
        <a
          href="https://winstockoptions.com"
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-blue-600 hover:text-blue-800 font-medium ml-2"
          title="TraderValue — EdgeOS stock signals, options strategies, SCTR scanner"
        >
          TraderValue signals ↗
        </a>
        <div className="text-sm px-2 py-1 rounded bg-gray-100">
          WS:{" "}
          <span
            className={
              wsState === "open"
                ? "text-green-600"
                : wsState === "connecting"
                ? "text-amber-600"
                : wsState === "error"
                ? "text-red-600"
                : "text-gray-600"
            }
          >
            {wsState}
          </span>
        </div>
        {typeof basis === "number" && (
          <div className="text-sm px-2 py-1 rounded bg-blue-50 text-blue-800">
            ES–SPX basis: {fmt(basis, 2)}
          </div>
        )}
        {err && <div className="text-sm text-red-600 ml-2">Error: {err}</div>}
        <div className="ml-auto text-xs text-gray-500">
          API_BASE: {API_BASE} · WS_URL: {WS_URL}
        </div>
      </div>

      {/* Headlines bar (single WS, deduped) */}
      <HeadlinesBar items={headlines} />

      {/* Layout */}
      <div className="p-4 grid gap-4" style={{ gridTemplateColumns: "1.2fr 1fr" }}>
        {/* Left column */}
        <div className="grid gap-4">
          {/* Overview (Equities) */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Overview (Equities)</div>
            <div className="overflow-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left border-b">
                    <th className="py-1 pr-3">Symbol</th>
                    <th className="py-1 pr-3 text-right">Last</th>
                    <th className="py-1 pr-3 text-right">Bid</th>
                    <th className="py-1 pr-3 text-right">Ask</th>
                    <th className="py-1 pr-3 text-right">IV</th>
                    <th className="py-1 pr-3">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {equityRows.map((r) => (
                    <tr key={r.symbol} className="border-b last:border-0">
                      <td className="py-1 pr-3 font-mono">{r.symbol}</td>
                      <td className="py-1 pr-3 text-right">{marketFmt.price(r.symbol, r.last)}</td>
                      <td className="py-1 pr-3 text-right">{marketFmt.nbbo(r.bid)}</td>
                      <td className="py-1 pr-3 text-right">{marketFmt.nbbo(r.ask)}</td>
                      <td className="py-1 pr-3 text-right">{marketFmt.iv(r.iv)}</td>
                      <td className="py-1 pr-3">{tsAgo(r.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Options T&S (grouped) */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Options (read-only demo)</div>
            {optGrouped.length === 0 ? (
              <div className="text-sm text-gray-500">Waiting for chain snapshots…</div>
            ) : (
              <div className="flex flex-col gap-4">
                {optGrouped.map(({ key, rows }) => (
                  <div key={key} className="border rounded-md p-2">
                    <div className="text-sm font-semibold mb-2">{key}</div>
                    <div className="overflow-auto">
                      <table className="min-w-full text-sm">
                        <thead>
                          <tr className="text-left border-b">
                            <th className="py-1 pr-3">Strike</th>
                            <th className="py-1 pr-3">Right</th>
                            <th className="py-1 pr-3 text-right">Last</th>
                            <th className="py-1 pr-3 text-right">Bid</th>
                            <th className="py-1 pr-3 text-right">Ask</th>
                            <th className="py-1 pr-3">Age</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r, i) => (
                            <tr key={`${key}:${i}`} className="border-b last:border-0">
                              <td className="py-1 pr-3">{r.strike}</td>
                              <td className="py-1 pr-3">{r.right}</td>
                              <td className="py-1 pr-3 text-right">{fmt(r.last, 2)}</td>
                              <td className="py-1 pr-3 text-right">{fmtOrDashIfZero(r.bid, 2)}</td>
                              <td className="py-1 pr-3 text-right">{fmtOrDashIfZero(r.ask, 2)}</td>
                              <td className="py-1 pr-3">{tsAgo(r.ts)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right column */}
        <div className="grid gap-4">
          {/* Watchlist */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Watchlist</div>
            <div className="flex gap-2 mb-2">
              <input
                value={newSym}
                onChange={(e) => setNewSym(e.target.value)}
                placeholder="Add symbol (e.g., NVDA or /ES)"
                className="border rounded px-2 py-1 text-sm"
              />
              <button
                className="border rounded px-2 py-1 text-sm"
                onClick={() => {
                  if (newSym.trim()) addEquity(newSym);
                  setNewSym("");
                }}
              >
                Add
              </button>
            </div>
            <div className="text-sm font-medium mb-1">Equities</div>
            <ul className="list-disc ml-6 mb-3">
              {wl.equities.map((s) => (
                <li key={s} className="flex items-center gap-2">
                  <span className="font-mono">{s}</span>
                  <button className="text-xs text-red-600 underline" onClick={() => delEquity(s)}>
                    remove
                  </button>
                </li>
              ))}
              {wl.equities.length === 0 && <li className="text-gray-500">Empty</li>}
            </ul>

            <div className="text-sm font-medium mb-1">Options (read-only)</div>
            <ul className="list-disc ml-6">
              {wl.options.map((o, i) => (
                <li key={i} className="font-mono">
                  {o.underlying} {o.right} {o.strike} {o.expiration}
                </li>
              ))}
              {wl.options.length === 0 && <li className="text-gray-500">Empty</li>}
            </ul>
          </section>

          {/* Filters */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Filters</div>
            <div className="flex items-end gap-4 flex-wrap">
              <label className="text-sm">
                <div className="text-gray-600 mb-1">Min notional ($)</div>
                <input
                  type="number"
                  className="border rounded px-2 py-1 text-sm w-36"
                  value={minNotional}
                  onChange={(e) => setMinNotional(Math.max(0, Number(e.target.value || 0)))}
                  min={0}
                  step={1000}
                />
              </label>
              <label className="text-sm">
                <div className="text-gray-600 mb-1">Min contracts (qty)</div>
                <input
                  type="number"
                  className="border rounded px-2 py-1 text-sm w-36"
                  value={minQty}
                  onChange={(e) => setMinQty(Math.max(0, Number(e.target.value || 0)))}
                  min={0}
                  step={10}
                />
              </label>
              <button
                className="border rounded px-3 py-1 text-sm"
                onClick={() => {
                  setMinNotional(20000);
                  setMinQty(50);
                }}
              >
                Reset
              </button>
              <div className="text-xs text-gray-500 ml-auto">Applies to Sweeps &amp; Blocks lists</div>
            </div>
          </section>

          {/* Sweeps */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Sweeps</div>
            <div className="text-xs text-gray-500 mb-2">
              Showing {filteredSweeps.length} of {sweeps.length}
            </div>
            <div className="overflow-auto max-h-[360px]">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left border-b">
                    <th className="py-1 pr-3">UL</th>
                    <th className="py-1 pr-3">Right</th>
                    <th className="py-1 pr-3">Strike</th>
                    <th className="py-1 pr-3">Expiry</th>
                    <th className="py-1 pr-3">Side</th>
                    <th className="py-1 pr-3 text-right">Qty</th>
                    <th className="py-1 pr-3 text-right">Price</th>
                    <th className="py-1 pr-3 text-right">Notional</th>
                    <th className="py-1 pr-3">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSweeps.slice(0, 200).map((r, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="py-1 pr-3 font-mono">{r.ul}</td>
                      <td className="py-1 pr-3">{rightShort(r.right)}</td>
                      <td className="py-1 pr-3">{r.strike}</td>
                      <td className="py-1 pr-3">{r.expiry}</td>
                      <td className="py-1 pr-3">
                        <span className={`px-2 py-0.5 rounded border text-xs ${sideColor(r.side)}`}>{r.side}</span>
                      </td>
                      <td className="py-1 pr-3 text-right">{fmtQty(r.qty)}</td>
                      <td className="py-1 pr-3 text-right">{nf2.format(r.price)}</td>
                      <td className="py-1 pr-3 text-right">{fmtMoneyCompact(notionalOf(r))}</td>
                      <td className="py-1 pr-3">{tsAgo(r.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Blocks */}
          <section className="border rounded-lg p-3">
            <div className="font-semibold mb-2">Blocks</div>
            <div className="text-xs text-gray-500 mb-2">
              Showing {filteredBlocks.length} of {blocks.length}
            </div>
            <div className="overflow-auto max-h-[360px]">
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-left border-b">
                    <th className="py-1 pr-3">UL</th>
                    <th className="py-1 pr-3">Right</th>
                    <th className="py-1 pr-3">Strike</th>
                    <th className="py-1 pr-3">Expiry</th>
                    <th className="py-1 pr-3">Side</th>
                    <th className="py-1 pr-3 text-right">Qty</th>
                    <th className="py-1 pr-3 text-right">Price</th>
                    <th className="py-1 pr-3 text-right">Notional</th>
                    <th className="py-1 pr-3">Age</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBlocks.slice(0, 200).map((r, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="py-1 pr-3 font-mono">{r.ul}</td>
                      <td className="py-1 pr-3">{rightShort(r.right)}</td>
                      <td className="py-1 pr-3">{r.strike}</td>
                      <td className="py-1 pr-3">{r.expiry}</td>
                      <td className="py-1 pr-3">
                        <span className={`px-2 py-0.5 rounded border text-xs ${sideColor(r.side)}`}>{r.side}</span>
                      </td>
                      <td className="py-1 pr-3 text-right">{fmtQty(r.qty)}</td>
                      <td className="py-1 pr-3 text-right">{nf2.format(r.price)}</td>
                      <td className="py-1 pr-3 text-right">{fmtMoneyCompact(notionalOf(r))}</td>
                      <td className="py-1 pr-3">{tsAgo(r.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>

      {/* Footer */}
      <div className="border-t mt-4 py-3 px-4 flex items-center gap-4 text-xs text-gray-500 flex-wrap">
        <span>TradeFlash Lite · tradeflash.pro</span>
        <span className="text-gray-300">·</span>
        <a
          href="https://winstockoptions.com"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          TraderValue EdgeOS signals ↗
        </a>
        <span className="text-gray-300">·</span>
        <a
          href="https://winstockoptions.com/options-strategy/long-call"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          Options strategies ↗
        </a>
        <span className="text-gray-300">·</span>
        <a
          href="https://winstockoptions.com/sctr"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:text-blue-800 font-medium"
        >
          SCTR scanner ↗
        </a>
        <span className="ml-auto text-gray-400">Not financial advice.</span>
      </div>
    </>
  );
}
