// Arbitraje de tasas: futuro RFX20 contra una canasta de futuros de acciones
// del mismo vencimiento que replica su nocional.
//
// La canasta sale de minimizar el desvío diario contra el índice (un año de
// cierres) con el nocional calzado: 40 RFX20 = 13 GGAL + 9 PAMP + 5 YPFD + 17 TXAR.
// Contrato RFX20 = 1 índice; contrato de acción = 100 acciones.
import type { DashboardSnapshot, FutureQuote } from "../types";

export const ARB_ID = "ARB";
export const ARB_INDEX = "RFX20";
export const ARB_INDEX_CTTS = 40;
export const ARB_LEGS: { id: string; ctts: number }[] = [
  { id: "GGAL", ctts: 13 },
  { id: "PAMP", ctts: 9 },
  { id: "YPFD", ctts: 5 },
  { id: "TXAR", ctts: 17 },
];
const INDEX_MULT = 1;
const EQUITY_MULT = 100;

/** Cómo se llena una cantidad contra un lado del libro. */
export interface Fill {
  price: number | null; // precio promedio de lo que se llena
  filled: number; // contratos que se llenan (≤ pedido)
  avail: number; // contratos en todo el libro visible (5 niveles)
  depth: "top" | "levels" | "short"; // alcanza la 1ª punta / hacen falta más niveles / no alcanza
}

export interface ArbRow {
  id: string;
  ctts: number;
  spot: number | null;
  bid: Fill; // para vender `ctts`
  ask: Fill; // para comprar `ctts`
  tnaBid: number | null; // al precio promedio de llenado
  tnaAsk: number | null;
  notional: number | null; // a precio spot
}

/** Recorre el libro hasta llenar `qty`. Sin libro usa la mejor punta y su cantidad. */
function fill(levels: [number, number][] | undefined, best: number | null, bestSize: number | null, qty: number): Fill {
  const book: [number, number][] =
    levels && levels.length ? levels : best != null ? [[best, bestSize ?? 0]] : [];
  let left = qty;
  let cost = 0;
  let avail = 0;
  for (const [p, sz] of book) {
    if (p == null || sz == null) continue;
    avail += sz;
    const take = Math.min(left, sz);
    cost += take * p;
    left -= take;
  }
  const filled = qty - left;
  const top = book[0]?.[1] ?? 0;
  return {
    price: filled > 0 ? cost / filled : null,
    filled,
    avail,
    depth: top >= qty ? "top" : left <= 0 ? "levels" : "short",
  };
}

export interface ArbSide {
  edge: number | null; // diferencia de TNA a favor (fracción), al precio promedio de llenado
  pnl: number | null; // $ que se fijan al vencimiento con las cantidades de la canasta
  full: boolean; // el libro alcanza para llenar todas las patas
}

export interface ArbResult {
  label: string; // vencimiento (p.ej. DIC26)
  days: number | null;
  index: ArbRow;
  legs: ArbRow[];
  basket: { tnaBid: number | null; tnaAsk: number | null; notional: number | null };
  notionalDiff: number | null; // canasta / índice − 1
  sellIndex: ArbSide; // vender RFX20 (bid) / comprar canasta (ask)
  buyIndex: ArbSide; // comprar RFX20 (ask) / vender canasta (bid)
  signal: "sellIndex" | "buyIndex" | null;
}

const tna = (f: number | null, s: number | null, d: number | null) =>
  f != null && s && d ? (f / s - 1) * (365 / d) : null;

function row(id: string, ctts: number, mult: number, spot: number | null, f: FutureQuote | null): ArbRow {
  const bid = fill(f?.book?.bids, f?.bid ?? null, f?.bidSize ?? null, ctts);
  const ask = fill(f?.book?.asks, f?.ask ?? null, f?.askSize ?? null, ctts);
  const d = f?.daysToMaturity ?? null;
  return {
    id,
    ctts,
    spot,
    bid,
    ask,
    tnaBid: tna(bid.price, spot, d),
    tnaAsk: tna(ask.price, spot, d),
    notional: spot != null ? ctts * mult * spot : null,
  };
}

export function computeArb(snap: DashboardSnapshot | null): ArbResult | null {
  const idx = snap?.assets[ARB_INDEX];
  const fIdx = idx?.futures[0];
  if (!snap || !idx || !fIdx) return null;
  const days = fIdx.daysToMaturity;
  const index = row(ARB_INDEX, ARB_INDEX_CTTS, INDEX_MULT, idx.spot.ref, fIdx);

  // Cada pata con el futuro del mismo vencimiento que el RFX20.
  const legs = ARB_LEGS.map(({ id, ctts }) => {
    const a = snap.assets[id];
    const f = a?.futures.find((x) => x.maturityDate === fIdx.maturityDate) ?? null;
    return row(id, ctts, EQUITY_MULT, a?.spot.ref ?? null, f);
  });

  // TNA de la canasta: precio futuro total contra spot total (ponderado por nocional).
  const sum = (k: "bid" | "ask" | "spot") => {
    let t = 0;
    for (const l of legs) {
      const v = k === "spot" ? l.spot : l[k].price;
      if (v == null) return null;
      t += l.ctts * EQUITY_MULT * v;
    }
    return t;
  };
  const sSpot = sum("spot");
  const sBid = sum("bid");
  const sAsk = sum("ask");
  const basket = { tnaBid: tna(sBid, sSpot, days), tnaAsk: tna(sAsk, sSpot, days), notional: sSpot };

  const nIdx = index.notional;
  const notionalDiff = sSpot != null && nIdx ? sSpot / nIdx - 1 : null;
  const sIdx = index.spot;
  const fullSide = (k: "bid" | "ask", other: "bid" | "ask") =>
    index[k].depth !== "short" && legs.every((l) => l[other].depth !== "short");
  const idxBasis = (f: number | null) =>
    f != null && sIdx != null ? ARB_INDEX_CTTS * INDEX_MULT * (f - sIdx) : null;
  const basketBasis = (s: number | null) => (s != null && sSpot != null ? s - sSpot : null);
  const diff = (a: number | null, b: number | null) => (a != null && b != null ? a - b : null);

  const sellIndex: ArbSide = {
    edge: diff(index.tnaBid, basket.tnaAsk),
    pnl: diff(idxBasis(index.bid.price), basketBasis(sAsk)),
    full: fullSide("bid", "ask"),
  };
  const buyIndex: ArbSide = {
    edge: diff(basket.tnaBid, index.tnaAsk),
    pnl: diff(basketBasis(sBid), idxBasis(index.ask.price)),
    full: fullSide("ask", "bid"),
  };
  const th = snap.caucion.threshold;
  const signal =
    sellIndex.full && sellIndex.edge != null && sellIndex.edge > th
      ? "sellIndex"
      : buyIndex.full && buyIndex.edge != null && buyIndex.edge > th
        ? "buyIndex"
        : null;

  return {
    label: fIdx.label,
    days,
    index,
    legs,
    basket,
    notionalDiff,
    sellIndex,
    buyIndex,
    signal,
  };
}
