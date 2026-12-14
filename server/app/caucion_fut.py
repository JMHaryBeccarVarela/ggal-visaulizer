"""
Futuro de caución a 1 día (CAUC/MMMYY de A3).

Liquida contra la caución A3 a 1 día compuesta durante el mes del contrato,
expresada como TNA (guía de producto de A3):

    R = [ Π (1 + rᵢ · nᵢ / 365) − 1 ] × 365 / D × 100

  rᵢ  valor de referencia diario (TNA %) de cada día hábil del mes
  nᵢ  días corridos hasta el día hábil siguiente (1; 3 el viernes; más con feriados)
  D   días entre el primer día hábil del mes y el primer día hábil del siguiente

Con los días ya fijados (serie oficial) y una tasa para los que faltan:
  - valor justo: los días que faltan a la caución de A3 en vivo
  - tasa implícita: la tasa pareja de los días que faltan que hace R = precio
"""
from __future__ import annotations

from datetime import date

from .calendar_ar import first_business_day, month_business_days, next_business_day

# 1 punto de tasa (1%) = $8.219 por contrato (1 pb = $82,19).
PESOS_PER_POINT = 8219.0


def _contract_month(maturity: str | None) -> tuple[int, int] | None:
    if not maturity or len(maturity) != 8:
        return None
    return int(maturity[:4]), int(maturity[4:6])


def _solve_flat(target: float, fixed: float, ns: list[int]) -> float | None:
    """Tasa pareja x (TNA %) con fixed · Π(1 + x·n/365) = target. Bisección."""
    if not ns:
        return None
    f = lambda x: fixed * _prod(x, ns) - target  # noqa: E731
    lo, hi = -50.0, 500.0
    if f(lo) > 0 or f(hi) < 0:
        return None
    for _ in range(80):
        mid = (lo + hi) / 2
        if f(mid) > 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def _prod(rate_pct: float, ns: list[int]) -> float:
    g = 1.0
    for n in ns:
        g *= 1 + rate_pct / 100 * n / 365
    return g


def analyze(fut: dict, series: dict[date, float], live: float | None, today: date,
            threshold: float) -> dict | None:
    """Fixing, valor justo y tasas implícitas de un CAUC. threshold en puntos de TNA."""
    ym = _contract_month(fut.get("maturityDate"))
    if not ym:
        return None
    year, month = ym
    days = month_business_days(year, month)
    if not days:
        return None
    start = first_business_day(year, month)
    D = (next_business_day(days[-1]) - start).days

    fixed = 1.0
    fixed_days = 0       # días corridos ya cubiertos por fijaciones
    rest: list[int] = []  # nᵢ de los días que faltan
    for d in days:
        n = (next_business_day(d) - d).days
        r = series.get(d)
        if r is not None and d <= today:
            fixed *= 1 + r / 100 * n / 365
            fixed_days += n
        else:
            rest.append(n)
    rest_days = sum(rest)

    # Tasa para lo que falta: la caución A3 en vivo, o la última oficial.
    last_official = series[max(series)] if series else None
    proj_rate = live if live is not None else last_official
    fair = None
    if proj_rate is not None:
        fair = (fixed * _prod(proj_rate, rest) - 1) * 365 / D * 100

    def implied(price: float | None) -> float | None:
        if price is None:
            return None
        if not rest:
            return None
        return _solve_flat(1 + price / 100 * D / 365, fixed, rest)

    bid, ask, last = fut.get("bid"), fut.get("ask"), fut.get("last")
    edge_sell = bid - fair if (bid is not None and fair is not None) else None  # vender al bid
    edge_buy = fair - ask if (ask is not None and fair is not None) else None    # comprar al ask
    signal = None
    if edge_sell is not None and edge_sell > threshold:
        signal = "sell"
    elif edge_buy is not None and edge_buy > threshold:
        signal = "buy"

    return {
        "D": D,
        "fixedDays": fixed_days,
        "restDays": rest_days,
        "accruedTna": (fixed - 1) * 365 / fixed_days * 100 if fixed_days else None,
        "projRate": proj_rate,
        "fair": fair,
        "impliedBid": implied(bid),
        "impliedLast": implied(last),
        "impliedAsk": implied(ask),
        "edgeSell": edge_sell,
        "edgeBuy": edge_buy,
        "pesosSell": edge_sell * PESOS_PER_POINT if edge_sell is not None else None,
        "pesosBuy": edge_buy * PESOS_PER_POINT if edge_buy is not None else None,
        "sensitivity": rest_days / D if D else None,  # puntos de R por punto de caución
        "signal": signal,
    }
