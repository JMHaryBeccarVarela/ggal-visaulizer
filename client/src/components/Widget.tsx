import { useEffect, useRef } from "react";
import { selectAsset, useMarket } from "../store/market";
import { spreadClass, signalText } from "../lib/rates";
import { ARB_ID, ARB_INDEX_CTTS, computeArb } from "../lib/arb";
import {
  fmtSpot,
  fmtUsd,
  fmtSignedPct,
  fmtPct,
  fmtPrice,
  fmtNum,
  fmtInt,
} from "../lib/format";

const chgClass = (v: number | null | undefined) =>
  v == null || v === 0 ? "" : v > 0 ? "good" : "bad";

/** Pestañas de activos: se resaltan (y titilan) cuando el activo tiene cartel. */
function Tabs() {
  const snapshot = useMarket((s) => s.snapshot);
  const selected = useMarket((s) => s.selected);
  const setSelected = useMarket((s) => s.setSelected);
  if (!snapshot) return null;
  const current =
    selected === ARB_ID || snapshot.assets[selected] ? selected : snapshot.order[0];
  const arbSig = computeArb(snapshot)?.signal;
  return (
    <div className="tabs">
      {snapshot.order.map((id) => {
        const a = snapshot.assets[id];
        if (!a) return null;
        return (
          <button
            key={id}
            onClick={() => setSelected(id)}
            className={`tab ${id === current ? "sel" : ""} ${a.signal ? `sig-${a.signal}` : ""}`}
            title={signalText(a.signal) ?? undefined}
          >
            {a.label}
          </button>
        );
      })}
      <button
        onClick={() => setSelected(ARB_ID)}
        className={`tab ${current === ARB_ID ? "sel" : ""} ${
          arbSig === "sellIndex" ? "sig-sell" : arbSig === "buyIndex" ? "sig-buy" : ""
        }`}
        title="RFX20 vs canasta de futuros"
      >
        ARB
      </button>
    </div>
  );
}

/** Arbitraje de tasas: futuro RFX20 contra la canasta de futuros que lo replica. */
function ArbPanel() {
  const snapshot = useMarket((s) => s.snapshot);
  const arb = computeArb(snapshot);
  if (!arb) return <div className="empty">esperando datos…</div>;
  const legs = arb.legs.map((l) => `${l.ctts} ${l.id}`).join(" · ");
  // Rojo si el libro (5 niveles) no alcanza para llenar todos los contratos.
  const short = (sideOk: boolean) => (sideOk ? "" : "bad");
  const idxBidOk = arb.index.bid.depth !== "short";
  const idxAskOk = arb.index.ask.depth !== "short";
  const basBidOk = arb.legs.every((l) => l.bid.depth !== "short");
  const basAskOk = arb.legs.every((l) => l.ask.depth !== "short");
  const line = (
    name: string,
    s: { edge: number | null; pnl: number | null; full: boolean },
    hit: boolean,
  ) => (
    <tr>
      <td className="l">{name}</td>
      <td className={`b ${hit ? "good" : !s.full ? "bad" : ""}`}>{fmtSignedPct(s.edge)}</td>
      <td className={hit ? "good" : ""}>{s.pnl != null ? `$ ${fmtPrice(s.pnl, 0)}` : "—"}</td>
    </tr>
  );
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>
              {arb.label}
              {arb.days != null ? ` · ${arb.days}d` : ""}
            </th>
            <th>TNA bid</th>
            <th>TNA offer</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="l">RFX20 ({ARB_INDEX_CTTS})</td>
            <td className={`b ${short(idxBidOk)}`}>{fmtPct(arb.index.tnaBid)}</td>
            <td className={`b ${short(idxAskOk)}`}>{fmtPct(arb.index.tnaAsk)}</td>
          </tr>
          <tr>
            <td className="l">Canasta</td>
            <td className={`b ${short(basBidOk)}`}>{fmtPct(arb.basket.tnaBid)}</td>
            <td className={`b ${short(basAskOk)}`}>{fmtPct(arb.basket.tnaAsk)}</td>
          </tr>
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Arbitraje</th>
            <th>Dif. TNA</th>
            <th>$ al vto.</th>
          </tr>
        </thead>
        <tbody>
          {line("Vende RFX20 · compra canasta", arb.sellIndex, arb.signal === "sellIndex")}
          {line("Compra RFX20 · vende canasta", arb.buyIndex, arb.signal === "buyIndex")}
        </tbody>
      </table>
      <div className="leg">
        Canasta: {legs} (nocional {fmtSignedPct(arb.notionalDiff)}). TNA promedio ponderada por
        nocional, al precio que llena todos los contratos; en rojo si el libro no alcanza.
      </div>
    </>
  );
}

// Contenido del widget flotante (se monta dentro de la ventana Picture-in-Picture).
// Usa el mismo store global, así que se actualiza en tiempo real con el feed.
export function Widget() {
  const asset = useMarket(selectAsset);
  const caucion = useMarket((s) => s.snapshot?.caucion ?? null);
  const fx = useMarket((s) => s.snapshot?.fx ?? null);
  const feedEnabled = useMarket((s) => s.status?.feedEnabled ?? false);
  const wsConnected = useMarket((s) => s.wsConnected);

  const feedActive = useMarket((s) => s.status?.feedActive ?? true);
  const isArb = useMarket((s) => s.selected === ARB_ID);
  const live = feedEnabled && feedActive && wsConnected;
  const isRate = asset?.kind === "rate";
  const ext = asset?.ext ?? null;
  const spotRef = asset?.spot.ref ?? null;
  const futures = asset?.futures ?? [];

  // Al moverse el spot del activo, todo el widget se tiñe: verde si sube /
  // rojo si baja, con el tono según el tamaño del movimiento (>0,30% fuerte,
  // >0,15% medio, resto suave). Al cambiar de pestaña no se dispara.
  const assetId = asset?.id ?? null;
  const prev = useRef<{ id: string | null; v: number | null }>({ id: null, v: null });
  const rootRef = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<number | null>(null);
  useEffect(() => {
    if (isArb || spotRef == null || !isFinite(spotRef)) return;
    const p = prev.current.id === assetId ? prev.current.v : null;
    if (p != null && spotRef !== p) {
      // ownerDocument.body = el body de la ventana flotante (no el de la página).
      const b = rootRef.current?.ownerDocument?.body;
      if (b) {
        // Tono según la magnitud del movimiento (suave / medio / fuerte).
        const abs = Math.abs(spotRef - p) / p;
        const color = spotRef > p
          ? abs > 0.003 ? "#00b050" : abs > 0.0015 ? "#92d050" : "#c6efce"
          : abs > 0.003 ? "#ff0000" : abs > 0.0015 ? "#ff7c80" : "#ffc7ce";
        if (flashTimer.current != null) window.clearTimeout(flashTimer.current);
        b.style.transition = "none";
        b.style.background = color;
        void b.offsetWidth; // commit del color
        // Mantiene el color un momento y recién ahí se destiñe a blanco (dura más).
        flashTimer.current = window.setTimeout(() => {
          b.style.transition = "background 1.6s ease-out";
          b.style.background = "#ffffff";
        }, 350);
      }
    }
    prev.current = { id: assetId, v: spotRef };
  }, [spotRef, assetId, isArb]);

  // Vencimiento más cercano: tasas de bid/último/ask, precios, spread y volumen.
  const nearest = futures[0] ?? null;
  const sig = signalText(nearest?.signal);
  const spread =
    nearest && nearest.ask != null && nearest.bid != null ? nearest.ask - nearest.bid : null;
  const pts = (v: number | null | undefined) =>
    v == null ? "—" : `${v > 0 ? "+" : ""}${fmtPrice(v)}`;

  const spotText = asset ? fmtSpot(spotRef, asset.currency, isRate) : "—";
  // La referencia en dólares va en su propia fila, salvo que ya sea el spot.
  const showExtRow = ext != null && asset?.kind !== "ext";

  if (isArb) {
    return (
      <div className="w" ref={rootRef}>
        <Tabs />
        <ArbPanel />
      </div>
    );
  }

  return (
    <div className="w" ref={rootRef}>
      <Tabs />

      <table>
        <tbody>
          <tr>
            <td className="l">
              {asset?.label ?? "—"}{" "}
              {asset?.kind === "adr" || asset?.kind === "equity"
                ? asset.spot.used
                : isRate
                  ? "cauc. A3"
                  : asset?.spot.stale
                    ? "cierre ant."
                    : asset?.basketDate
                      ? "calc."
                      : "spot"}
              <span className={`dot ${live ? "on" : ""}`} />
            </td>
            <td className={`big ${spotText.length > 12 ? "long" : ""}`} colSpan={asset?.theoSpot != null ? 1 : 2}>
              {spotText}
            </td>
            {asset?.theoSpot != null && (
              <td className="theo">
                <div>teórico CCL</div>
                <div>{fmtPrice(asset.theoSpot, asset.theoSpot >= 100_000 ? 0 : 2)}</div>
              </td>
            )}
            <td className={`mid c ${chgClass(asset?.spot.changePct)}`}>
              {isRate ? "TNA" : fmtSignedPct(asset?.spot.changePct)}
            </td>
          </tr>
          {showExtRow && (
            <tr>
              <td className="l">{asset?.kind === "adr" ? "ADR" : "USD"}</td>
              <td colSpan={2}>{fmtUsd(ext?.last ?? null)}</td>
              <td className={`c ${chgClass(ext?.changePct)}`}>{fmtSignedPct(ext?.changePct)}</td>
            </tr>
          )}
        </tbody>
      </table>

      <table>
        <tbody>
          <tr>
            <td className="l">CCL</td>
            <td>{fmtPrice(fx?.cclBond)}</td>
            <td className={`c ${chgClass(fx?.cclChangePct)}`}>{fmtSignedPct(fx?.cclChangePct)}</td>
            <td className="l">MEP</td>
            <td>{fmtPrice(fx?.mep)}</td>
            <td className={`c ${chgClass(fx?.mepChangePct)}`}>{fmtSignedPct(fx?.mepChangePct)}</td>
          </tr>
          <tr>
            <td className="l">A3500</td>
            <td>{fmtPrice(fx?.a3500)}</td>
            <td className={`c ${chgClass(fx?.a3500ChangePct)}`}>{fmtSignedPct(fx?.a3500ChangePct)}</td>
            <td className="l">Brecha</td>
            <td colSpan={2} className="c" title="CCL / A3500 − 1">
              {fx?.cclBond != null && fx?.a3500 ? fmtSignedPct(fx.cclBond / fx.a3500 - 1) : "—"}
            </td>
          </tr>
        </tbody>
      </table>

      {nearest && (
        <table>
          <thead>
            <tr>
              <th>
                {nearest.label}
                {nearest.daysToMaturity != null ? ` · ${nearest.daysToMaturity}d` : ""}
              </th>
              <th>Bid</th>
              <th>Últ.</th>
              <th>Ask</th>
            </tr>
          </thead>
          <tbody>
            {sig && (
              <tr>
                <td colSpan={4} className={`sig ${nearest.signal === "sell" ? "bad" : "good"}`}>
                  {sig}
                  {nearest.signalEdge != null
                    ? ` (${isRate ? `${pts(nearest.signalEdge)} pts` : fmtSignedPct(nearest.signalEdge)})`
                    : ""}
                </td>
              </tr>
            )}
            {isRate ? (
              <>
                <tr>
                  <td className="l">Tasa %</td>
                  <td className="b">{fmtPrice(nearest.bid)}</td>
                  <td className="b">{fmtPrice(nearest.last)}</td>
                  <td className="b">{fmtPrice(nearest.ask)}</td>
                </tr>
                <tr>
                  <td className="l">
                    Implíc. <span className="leg">resto mes</span>
                  </td>
                  <td>{fmtPrice(nearest.fix?.impliedBid)}</td>
                  <td>{fmtPrice(nearest.fix?.impliedLast)}</td>
                  <td>{fmtPrice(nearest.fix?.impliedAsk)}</td>
                </tr>
                <tr>
                  <td className="l">
                    Justo{" "}
                    <span className="leg">
                      {nearest.fix ? `fij. ${nearest.fix.fixedDays}/${nearest.fix.D}d` : ""}
                    </span>
                  </td>
                  <td className="b" colSpan={3}>
                    {fmtPrice(nearest.fix?.fair, 3)}
                  </td>
                </tr>
                <tr>
                  <td className="l">
                    Ventaja <span className="leg">pts · vende / compra</span>
                  </td>
                  <td className={chgClass(nearest.fix?.edgeSell)}>{pts(nearest.fix?.edgeSell)}</td>
                  <td></td>
                  <td className={chgClass(nearest.fix?.edgeBuy)}>{pts(nearest.fix?.edgeBuy)}</td>
                </tr>
              </>
            ) : (
              <>
                <tr>
                  <td className="l">TNA</td>
                  <td className="b">{fmtPct(nearest.tnaBid)}</td>
                  <td className="b">{fmtPct(nearest.tnaLast)}</td>
                  <td className="b">{fmtPct(nearest.tnaAsk)}</td>
                </tr>
                <tr>
                  <td className="l">Precio</td>
                  <td>{fmtNum(nearest.bid)}</td>
                  <td>{fmtNum(nearest.last)}</td>
                  <td>{fmtNum(nearest.ask)}</td>
                </tr>
                {asset?.carry && (
                  <tr>
                    <td className="l">
                      Teórico <span className="leg">COC Cauc. {caucion?.days ?? 7}d.</span>
                    </td>
                    <td className="b">{fmtPct(nearest.tnaTheo)}</td>
                    <td colSpan={2}>{fmtNum(nearest.theoPrice)}</td>
                  </tr>
                )}
              </>
            )}
            <tr>
              <td className="l">Spread</td>
              <td className={asset?.kind === "adr" || asset?.kind === "equity" ? spreadClass(spread) : ""}>
                {spread != null ? fmtPrice(spread, 2) : "—"}
              </td>
              <td className="l">Vol.</td>
              <td>{fmtInt(nearest.volume)}</td>
            </tr>
          </tbody>
        </table>
      )}

      {futures.length === 0 && (
        <div className="empty">{!feedEnabled ? "datos en pausa" : feedActive ? "esperando datos…" : "fuera de horario"}</div>
      )}
    </div>
  );
}
