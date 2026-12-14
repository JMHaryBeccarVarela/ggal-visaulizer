"""
Días hábiles bursátiles en Argentina.

Los días inhábiles de 2025-2026 salen de la serie oficial de A3 (días de semana
sin valor de referencia de caución): feriados nacionales, puentes, Día del
Bancario (6/11) y el 24 y 31 de diciembre. Con el 24 y 31 inhábiles, el fixing
de CAUC coincide con el que publica A3.

2027 es la mejor estimación con los feriados ya fijados; los puentes los
define el Gobierno cada año, así que hay que revisarlo cuando se publiquen.
"""
from __future__ import annotations

from datetime import date, timedelta

HOLIDAYS: frozenset[date] = frozenset(
    date.fromisoformat(d)
    for d in (
        # 2025
        "2025-01-01", "2025-03-03", "2025-03-04", "2025-03-24", "2025-04-02",
        "2025-04-17", "2025-04-18", "2025-05-01", "2025-05-02", "2025-06-16",
        "2025-06-20", "2025-07-09", "2025-08-15", "2025-10-10", "2025-11-06",
        "2025-11-21", "2025-11-24", "2025-12-08", "2025-12-24", "2025-12-25",
        "2025-12-31",
        # 2026
        "2026-01-01", "2026-02-16", "2026-02-17", "2026-03-23", "2026-03-24",
        "2026-04-02", "2026-04-03", "2026-05-01", "2026-05-25", "2026-06-15",
        "2026-07-09", "2026-07-10", "2026-08-17", "2026-10-12", "2026-11-06",
        "2026-11-09", "2026-11-10", "2026-11-23", "2026-12-07", "2026-12-08",
        "2026-12-24", "2026-12-25", "2026-12-31",
        # 2027 (estimado: sin puentes)
        "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-24", "2027-03-25",
        "2027-03-26", "2027-04-02", "2027-05-25", "2027-06-17", "2027-07-09",
        "2027-08-16", "2027-10-11", "2027-11-22", "2027-12-08", "2027-12-24",
        "2027-12-31",
    )
)


def is_business_day(d: date) -> bool:
    return d.weekday() < 5 and d not in HOLIDAYS


def next_business_day(d: date) -> date:
    d += timedelta(days=1)
    while not is_business_day(d):
        d += timedelta(days=1)
    return d


def first_business_day(year: int, month: int) -> date:
    d = date(year, month, 1)
    return d if is_business_day(d) else next_business_day(d)


def month_business_days(year: int, month: int) -> list[date]:
    d = first_business_day(year, month)
    out = []
    while d.month == month:
        out.append(d)
        d = next_business_day(d)
    return out
