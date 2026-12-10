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

export interface ArbRow {
  id: string;
  ctts: number;
  spot: number | null;
  bid: number | null;
  ask: number | null;
  tnaBid: number | null;
  tnaAsk: number | null;
  notional: number | null; // a precio spot
}

export interface ArbSide {
  edge: number | null; // diferencia de TNA a favor (fracción), ejecutando en las puntas
  pnl: number | null; // $ que se fijan al vencimiento con las cantidades de la canasta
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
  return {
    id,
    ctts,
    spot,
    bid: f?.bid ?? null,
    ask: f?.ask ?? null,
    tnaBid: f?.tnaBid ?? null,
    tnaAsk: f?.tnaAsk ?? null,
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
      const v = l[k];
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
  const idxBasis = (f: number | null) =>
    f != null && sIdx != null ? ARB_INDEX_CTTS * INDEX_MULT * (f - sIdx) : null;
  const basketBasis = (s: number | null) => (s != null && sSpot != null ? s - sSpot : null);
  const diff = (a: number | null, b: number | null) => (a != null && b != null ? a - b : null);

  const sellIndex: ArbSide = {
    edge: diff(index.tnaBid, basket.tnaAsk),
    pnl: diff(idxBasis(index.bid), basketBasis(sAsk)),
  };
  const buyIndex: ArbSide = {
    edge: diff(basket.tnaBid, index.tnaAsk),
    pnl: diff(basketBasis(sBid), idxBasis(index.ask)),
  };
  const th = snap.caucion.threshold;
  const signal =
    sellIndex.edge != null && sellIndex.edge > th
      ? "sellIndex"
      : buyIndex.edge != null && buyIndex.edge > th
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
