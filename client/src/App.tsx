import { useEffect } from "react";
import { Header } from "./components/Header";
import { Price } from "./components/Price";
import { selectAsset, useMarket } from "./store/market";
import { connectWs } from "./lib/ws";
import { openWidget, closeWidget, pipSupported, isWidgetOpen } from "./lib/pip";
import { signalText, spreadClass } from "./lib/rates";
import {
  fmtDate,
  fmtInt,
  fmtPct,
  fmtPrice,
  fmtSignedPct,
  fmtTime,
} from "./lib/format";
import type {
  AssetSnapshot,
  CaucionBlock,
  ExtQuote,
  FxBlock,
  LocalQuote,
} from "./types";

// Relleno de formato condicional según el signo.
function signClass(v: number | null | undefined): string {
  if (v == null || !isFinite(v) || v === 0) return "";
  return v > 0 ? "good" : "bad";
}

/** Menú de activos: la pestaña se resalta cuando el activo tiene cartel. */
function AssetTabs() {
  const snapshot = useMarket((s) => s.snapshot);
  const selected = useMarket((s) => s.selected);
  const setSelected = useMarket((s) => s.setSelected);
  if (!snapshot) return null;
  const current = snapshot.assets[selected] ? selected : snapshot.order[0];
  return (
    <div className="flex flex-wrap pl-px">
      {snapshot.order.map((id) => {
        const a = snapshot.assets[id];
        if (!a) return null;
        const sig = a.signal ? `sig-${a.signal}` : "";
        return (
          <button
            key={id}
            onClick={() => setSelected(id)}
            className={`tab ${id === current ? "sel" : ""} ${sig}`}
            title={signalText(a.signal) ?? undefined}
          >
            {a.label}
            {a.signal && (a.signal === "sell" ? " ▼" : " ▲")}
          </button>
        );
      })}
    </div>
  );
}

/** Fila de la tabla de contado (acción, índice, ADR o referencia externa). */
function SpotRow({
  name,
  market,
  q,
  highlight,
}: {
  name: string;
  market: string;
  q: ExtQuote | LocalQuote | null;
  highlight?: boolean;
}) {
  return (
    <tr>
      <td className="lbl">
        {name}
        {highlight && <span className="font-normal"> (spot)</span>}
      </td>
      <td className="t">{market}</td>
      <td className="font-bold">
        <Price value={q?.ref} />
      </td>
      <td className={signClass(q?.changePct)}>{fmtSignedPct(q?.changePct)}</td>
      <td>{fmtInt(q?.bidSize)}</td>
      <td>
        <Price value={q?.bid} />
      </td>
      <td>
        <Price value={q?.ask} />
      </td>
      <td>{fmtInt(q?.askSize)}</td>
      <td>{fmtPrice(q?.open)}</td>
      <td>{fmtPrice(q?.prevClose)}</td>
      <td>{fmtPrice(q?.high)}</td>
      <td>{fmtPrice(q?.low)}</td>
      <td>{fmtInt(q?.volume)}</td>
      <td className="c">{fmtTime(q?.ts)}</td>
    </tr>
  );
}

/** Referencias: caución y, si el activo tiene par en dólares, CCL y valor teórico. */
function ReferenceTable({
  asset,
  fx,
  caucion,
}: {
  asset: AssetSnapshot;
  fx: FxBlock;
  caucion: CaucionBlock;
}) {
  const hasUsdPair = asset.currency === "ARS" && asset.ext != null && asset.kind !== "ext";
  const cols: { head: string; cell: React.ReactNode; cls?: string }[] = [];
  if (hasUsdPair) {
    const ratio = fmtInt(asset.ratio);
    cols.push(
      { head: `${fx.bondArs} (${fx.settlement})`, cell: <Price value={fx.bondArsLast} /> },
      { head: `${fx.bondUsd} (${fx.settlement})`, cell: <Price value={fx.bondUsdLast} decimals={3} /> },
      { head: `CCL ${fx.bondArs}`, cell: <Price value={fx.cclBond} />, cls: "font-bold" },
      {
        head: asset.kind === "adr" ? `CCL ${asset.label} (ADR)` : `Dólar implícito ${asset.label}`,
        cell: <Price value={asset.ccl} />,
        cls: "font-bold",
      },
      {
        head: `Brecha ${asset.label} vs bono`,
        cell: fmtSignedPct(asset.gapPct),
        cls: signClass(asset.gapPct),
      },
      {
        head:
          asset.kind === "adr"
            ? `Acción teórica (ADR × CCL ÷ ${ratio})`
            : `${asset.label} teórico (USD × CCL)`,
        cell: <Price value={asset.theoSpot} />,
        cls: "font-bold",
      },
      {
        head: "Spot − teórico",
        cell:
          asset.theoDiff != null
            ? `${fmtPrice(asset.theoDiff)} (${fmtSignedPct(asset.theoDiffPct)})`
            : "—",
        cls: signClass(asset.theoDiff),
      },
    );
  }
  cols.push({ head: `Caución ${caucion.days ?? 7}d (TNA)`, cell: fmtPct(caucion.tna) });
  if (caucion.shortDays != null && caucion.shortDays !== caucion.days) {
    cols.push({ head: `Caución ${caucion.shortDays}d (TNA)`, cell: fmtPct(caucion.shortTna) });
  }
  return (
    <div className="overflow-x-auto">
      <table className="xl">
        <thead>
          <tr>
            <th className="title" colSpan={cols.length}>
              {hasUsdPair ? "Dólar CCL, valor teórico y caución" : "Caución en pesos"}
            </th>
          </tr>
          <tr>
            {cols.map((c) => (
              <th key={c.head}>{c.head}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {cols.map((c) => (
              <td key={c.head} className={c.cls}>
                {c.cell}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Contado: el spot del activo y su referencia en dólares. */
function SpotTable({ asset }: { asset: AssetSnapshot }) {
  if (asset.kind === "rate") return null; // la referencia (caución) ya está arriba
  const { spot, ext, extLabel } = asset;
  return (
    <div className="overflow-x-auto">
      <table className="xl">
        <thead>
          <tr>
            <th className="title" colSpan={14}>
              Contado
            </th>
          </tr>
          <tr>
            <th>Instrumento</th>
            <th>Mercado</th>
            <th>Último</th>
            <th>Var. %</th>
            <th>Cant.</th>
            <th>Bid</th>
            <th>Ask</th>
            <th>Cant.</th>
            <th>Apertura</th>
            <th>Cierre ant.</th>
            <th>Máximo</th>
            <th>Mínimo</th>
            <th>Volumen</th>
            <th>Hora</th>
          </tr>
        </thead>
        <tbody>
          {(asset.kind === "adr" || asset.kind === "equity") && (
            <>
              {asset.kind === "adr" && (
                <SpotRow name={extLabel ?? "ADR"} market="NYSE/NASDAQ · USD" q={ext} />
              )}
              <SpotRow
                name={`${asset.label} 24hs`}
                market="BYMA · ARS"
                q={spot.t24}
                highlight={spot.used === "24hs"}
              />
              <SpotRow
                name={`${asset.label} CI`}
                market="BYMA · ARS"
                q={spot.ci}
                highlight={spot.used === "CI"}
              />
            </>
          )}
          {asset.kind === "index" && (
            <>
              <SpotRow
                name={`Índice ${asset.label}${asset.basketDate ? " (calc.)" : ""}`}
                market={asset.basketDate ? "BYMA 24hs · ARS" : "Rofex · ARS"}
                q={spot.index}
                highlight
              />
              {ext && <SpotRow name={extLabel ?? "Ref."} market="USD" q={ext} />}
            </>
          )}
          {asset.kind === "ext" && (
            <SpotRow
              name={`${asset.label} ref. (${extLabel ?? ""}${
                asset.extScale !== 1 ? ` × ${fmtPrice(asset.extScale)}` : ""
              })`}
              market={asset.currency}
              q={ext}
              highlight
            />
          )}
          {asset.basketDate && (
            <tr>
              <td className="note" colSpan={14}>
                Calculado en vivo como Σ cantidad × último 24hs con la cartera vigente de A3
                Mercados ({asset.basketDate}); una acción que todavía no operó entra con su
                cierre ({spot.index?.componentsLive ?? 0}/{spot.index?.components ?? 20}{" "}
                operaron hoy). El cierre anterior es el valor oficial del índice.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Futuros de tasa (CAUC): el precio ya es una tasa; se compara contra la caución. */
function RateFuturesTable({ asset, caucion }: { asset: AssetSnapshot; caucion: CaucionBlock }) {
  const pts = (v: number | null | undefined) =>
    v == null ? "—" : `${v > 0 ? "+" : ""}${fmtPrice(v)}`;
  const pesos = (v: number | null | undefined) =>
    v == null ? "—" : `${v > 0 ? "+" : ""}${fmtInt(Math.round(v))}`;
  const thr = caucion.caucThreshold ?? 0.5;
  const edgeCls = (v: number | null | undefined) =>
    v == null ? "" : v > thr ? "pos font-bold" : v < 0 ? "neg" : "";
  return (
    <div className="overflow-x-auto">
      <table className="xl">
        <thead>
          <tr>
            <th className="title" colSpan={17}>
              Futuros {asset.label} (A3) · caución A3 1 día: en vivo {fmtPrice(caucion.a3Live)}% · última
              oficial {fmtPrice(caucion.a3Last)}% ({fmtDate(caucion.a3LastDate?.replace(/-/g, ""))}) · fixing
              proyectado A3 {fmtPrice(caucion.a3Projected)}%
            </th>
          </tr>
          <tr>
            <th rowSpan={2}>Futuro</th>
            <th rowSpan={2}>Vto.</th>
            <th colSpan={2}>Fijado</th>
            <th colSpan={3}>Tasa (TNA %)</th>
            <th colSpan={3}>Caución implícita resto del mes</th>
            <th rowSpan={2}>Valor justo</th>
            <th colSpan={2}>Ventaja vs justo (pts)</th>
            <th colSpan={2}>$ por contrato</th>
            <th rowSpan={2}>Volumen</th>
            <th rowSpan={2}>Int. abierto</th>
          </tr>
          <tr>
            <th>Días</th>
            <th>TNA</th>
            <th>Bid</th>
            <th>Último</th>
            <th>Ask</th>
            <th>Bid</th>
            <th>Último</th>
            <th>Ask</th>
            <th>Vende</th>
            <th>Compra</th>
            <th>Vende</th>
            <th>Compra</th>
          </tr>
        </thead>
        <tbody>
          {asset.futures.map((f) => {
            const x = f.fix;
            return (
              <tr key={f.symbol}>
                <td className="lbl">{f.label}</td>
                <td className="c">{fmtDate(f.maturityDate)}</td>
                <td className="c">{x ? `${x.fixedDays}/${x.D}` : "—"}</td>
                <td>{fmtPrice(x?.accruedTna)}</td>
                <td>
                  <Price value={f.bid} />
                </td>
                <td className="font-bold">
                  <Price value={f.last} />
                </td>
                <td>
                  <Price value={f.ask} />
                </td>
                <td>{fmtPrice(x?.impliedBid)}</td>
                <td>{fmtPrice(x?.impliedLast)}</td>
                <td>{fmtPrice(x?.impliedAsk)}</td>
                <td className="font-bold">{fmtPrice(x?.fair, 3)}</td>
                <td className={edgeCls(x?.edgeSell)}>{pts(x?.edgeSell)}</td>
                <td className={edgeCls(x?.edgeBuy)}>{pts(x?.edgeBuy)}</td>
                <td className={edgeCls(x?.edgeSell)}>{pesos(x?.pesosSell)}</td>
                <td className={edgeCls(x?.edgeBuy)}>{pesos(x?.pesosBuy)}</td>
                <td>{fmtInt(f.volume)}</td>
                <td>{fmtInt(f.openInterest)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-1 text-xs text-gray-600">
        Fixing = caución A3 a 1 día compuesta en el mes (TNA, base 365). Valor justo: días fijados con la
        serie oficial y los que faltan a la caución A3 en vivo. Implícita: caución pareja que hace falta en
        los días que faltan para llegar al precio. Vende = bid − justo; compra = justo − ask. 1 pt = $8.219
        por contrato. Cartel desde {fmtPrice(thr)} pts.
      </p>
    </div>
  );
}

/** Futuros: puntas, tasas implícitas, teórico por caución y cartel. */
function FuturesTable({
  asset,
  caucion,
  feedEnabled,
}: {
  asset: AssetSnapshot;
  caucion: CaucionBlock;
  feedEnabled: boolean;
}) {
  const carry = asset.carry;
  const cols = carry ? 17 : 14;
  // El semáforo del spread está calibrado para acciones (ticks de $1).
  const spreadCls = (s: number | null) => (asset.kind === "adr" || asset.kind === "equity" ? spreadClass(s) : "");
  return (
    <div className="overflow-x-auto">
      <table className="xl">
        <thead>
          <tr>
            <th className="title" colSpan={cols}>
              Futuros {asset.label} (Rofex) · tasas{asset.currency === "USD" ? " en USD" : ""} vs{" "}
              {asset.kind === "adr" || asset.kind === "equity" ? `${asset.label} ${asset.spot.used}` : asset.spot.used}
            </th>
          </tr>
          <tr>
            <th rowSpan={2}>Futuro</th>
            <th rowSpan={2}>Vto.</th>
            <th rowSpan={2}>Días</th>
            <th colSpan={4}>Precios</th>
            <th colSpan={3}>TNA implícita</th>
            {carry && <th colSpan={2}>Teórico (caución)</th>}
            {carry && <th rowSpan={2}>Señal</th>}
            <th rowSpan={2}>TEA últ.</th>
            <th rowSpan={2}>Spot al operar</th>
            <th rowSpan={2}>Volumen</th>
            <th rowSpan={2}>Int. abierto</th>
          </tr>
          <tr>
            <th>Bid</th>
            <th>Último</th>
            <th>Ask</th>
            <th>Spread</th>
            <th>Bid</th>
            <th>Último</th>
            <th>Ask</th>
            {carry && <th>TNA</th>}
            {carry && <th>Precio</th>}
          </tr>
        </thead>
        <tbody>
          {asset.futures.length === 0 ? (
            <tr>
              <td className="note" colSpan={cols}>
                {feedEnabled
                  ? `Esperando futuros de ${asset.label}…`
                  : "Sin datos (feed apagado)"}
              </td>
            </tr>
          ) : (
            asset.futures.map((f) => {
              const spread = f.ask != null && f.bid != null ? f.ask - f.bid : null;
              const sig = signalText(f.signal);
              return (
                <tr key={f.symbol}>
                  <td className="lbl">{f.label}</td>
                  <td className="c">{fmtDate(f.maturityDate)}</td>
                  <td>{f.daysToMaturity ?? "—"}</td>
                  <td>
                    <Price value={f.bid} />
                  </td>
                  <td className="font-bold">
                    <Price value={f.last} />
                  </td>
                  <td>
                    <Price value={f.ask} />
                  </td>
                  <td className={spreadCls(spread)}>{fmtPrice(spread)}</td>
                  <td>{fmtPct(f.tnaBid)}</td>
                  <td className="font-bold">{fmtPct(f.tnaLast)}</td>
                  <td>{fmtPct(f.tnaAsk)}</td>
                  {carry && <td className="font-bold">{fmtPct(f.tnaTheo)}</td>}
                  {carry && <td>{fmtPrice(f.theoPrice)}</td>}
                  {carry && (
                    <td
                      className={`c font-bold ${
                        f.signal === "sell" ? "bad" : f.signal === "buy" ? "good" : ""
                      }`}
                    >
                      {sig
                        ? `${sig}${f.signalEdge != null ? ` (${fmtSignedPct(f.signalEdge)})` : ""}`
                        : "—"}
                    </td>
                  )}
                  <td>{fmtPct(f.rates.tea)}</td>
                  <td>{fmtPrice(f.tradeSpot)}</td>
                  <td>{fmtInt(f.volume)}</td>
                  <td>{fmtInt(f.openInterest)}</td>
                </tr>
              );
            })
          )}
          <tr>
            <td className="note" colSpan={cols}>
              TNA bid/ask contra el spot actual · TNA y TEA del último operado contra el spot
              del instante de la operación (vacío hasta ver una operación en vivo)
              {carry
                ? ` · Teórico = cost of carry renovando la caución · Señal si la punta se aleja más de ${fmtPct(
                    caucion.threshold,
                  )} de TNA de la teórica.`
                : " · Sin teórico ni señal: el futuro cotiza en dólares y la caución es en pesos."}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default function App() {
  useEffect(() => {
    connectWs();
  }, []);

  // Shortcuts del widget: Alt+1 muestra, Alt+2 esconde.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
      if (e.code === "Digit1" || e.code === "Numpad1") {
        e.preventDefault();
        if (pipSupported() && !isWidgetOpen()) openWidget().catch(() => {});
      } else if (e.code === "Digit2" || e.code === "Numpad2") {
        e.preventDefault();
        closeWidget();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const snapshot = useMarket((s) => s.snapshot);
  const feedEnabled = useMarket((s) => s.status?.feedEnabled ?? false);
  const offHours = useMarket(
    (s) => (s.status?.feedEnabled ?? false) && s.status?.feedActive === false,
  );
  const asset = useMarket(selectAsset);

  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-[1400px] space-y-5 px-4 py-4">
        {!feedEnabled && (
          <div className="warn border border-border px-3 py-1">
            <b>Datos en pausa.</b> Encendé la traída en tiempo real con el botón{" "}
            <b>▶ Encender datos</b>.
          </div>
        )}
        {offHours && (
          <div className="warn border border-border px-3 py-1">
            <b>Fuera del horario de mercado.</b> El feed está encendido pero desconectado; se
            reconecta solo cuando abre BYMA (11:00) o NYSE. Los precios son los últimos de la
            rueda.
          </div>
        )}

        <AssetTabs />

        {!snapshot || !asset ? (
          <div className="border border-border px-3 py-1 text-text-dim">
            Esperando datos del server…
          </div>
        ) : (
          <>
            {asset.spot.stale && (
              <div className="warn border border-border px-3 py-1">
                <b>Spot de {asset.label} sin valor en vivo:</b> todavía no hay precios del
                día, así que las tasas contra el spot están desfasadas y no se muestra cartel.
              </div>
            )}
            {asset.kind !== "rate" && (
              <ReferenceTable asset={asset} fx={snapshot.fx} caucion={snapshot.caucion} />
            )}
            <SpotTable asset={asset} />
            {asset.kind === "rate" ? (
              <RateFuturesTable asset={asset} caucion={snapshot.caucion} />
            ) : (
              <FuturesTable asset={asset} caucion={snapshot.caucion} feedEnabled={feedEnabled} />
            )}
          </>
        )}

        <footer className="pb-6 text-[13px] text-text-dim">
          Datos: Primary API (pyRofex · BYMA/Rofex) + Finnhub (ADR) + A3 Mercados (caución de referencia).
          Planilla informativa — no operativa.
        </footer>
      </main>
    </div>
  );
}
