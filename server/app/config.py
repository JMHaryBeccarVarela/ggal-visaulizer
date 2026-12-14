"""Configuración del server, cargada desde server/.env.

Dos fuentes de datos:
  - Primary API (pyRofex) → acciones en BYMA (MERV) + futuros (ROFX).
  - Finnhub               → ADRs en NYSE/NASDAQ.

Primary es obligatorio. Finnhub es opcional: sin la key, el server levanta
igual y los ADRs aparecen vacíos.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

# Cargar .env ubicado en server/ (un nivel arriba de app/)
_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(_ENV_PATH)


def _require(name: str) -> str:
    val = os.environ.get(name)
    if not val:
        raise RuntimeError(f"Falta variable de entorno requerida: {name}")
    return val


def _env(name: str, default: str) -> str:
    """Devuelve el default si la variable no está o está vacía (p.ej.
    `CAUCION_DAYS=` sin valor), para que un .env a medio llenar no rompa."""
    val = os.environ.get(name)
    return val if val else default


@dataclass(frozen=True)
class Config:
    # ---- Primary / pyRofex (BYMA + Rofex vía Veta) ----
    user: str
    password: str
    account: str
    rest_url: str
    ws_url: str

    # ---- GGAL en Primary ----
    equity_ticker: str        # ticker de la acción en BYMA, p.ej. "GGAL"
    futures_market: str       # marketId de los futuros, p.ej. "ROFX"
    spot_settlement: str      # "24hs" | "CI": plazo usado como spot para la tasa
    max_futures: int          # cuántos vencimientos mostrar (0 = todos los listados)

    # ---- Tasa teórica (cost of carry) y CCL por bonos ----
    caucion_days: int         # plazo de la caución en pesos usada como libre de riesgo
    caucion_short_days: int   # caución corta: referencia de los futuros de tasa (CAUC)
    signal_threshold: float   # diferencia mínima de TNA (fracción) para el cartel
    cauc_threshold: float     # CAUC: diferencia mínima contra el fixing proyectado (puntos de TNA)
    bond_ars: str             # bono en pesos para el CCL, p.ej. "AL30"
    bond_usd: str             # misma especie en dólar cable, p.ej. "AL30C"
    bond_mep: str             # misma especie en dólar MEP, p.ej. "AL30D"
    bond_settlement: str      # plazo de los bonos: "24hs" | "CI"

    # ---- ADR GGAL en NYSE/NASDAQ ----
    finnhub_key: str          # Finnhub: quote consolidado del ADR
    adr_symbol: str           # ticker del ADR, p.ej. "GGAL"
    adr_ratio: float          # acciones ordinarias por ADR (GGAL = 10)

    # ---- Server ----
    host: str
    port: int
    log_level: str
    cors_origins: str         # "*" o lista separada por comas (orígenes permitidos)

    @property
    def finnhub_enabled(self) -> bool:
        return bool(self.finnhub_key)


config = Config(
    user=_require("PRIMARY_USER"),
    password=_require("PRIMARY_PASS"),
    account=os.environ.get("PRIMARY_ACCOUNT", ""),
    rest_url=_env("PRIMARY_REST_URL", "https://api.veta.xoms.com.ar/"),
    ws_url=_env("PRIMARY_WS_URL", "wss://api.veta.xoms.com.ar/"),
    equity_ticker=_env("GGAL_EQUITY_TICKER", "GGAL"),
    futures_market=_env("GGAL_FUTURES_MARKET", "ROFX"),
    spot_settlement=_env("GGAL_SPOT_SETTLEMENT", "24hs"),
    max_futures=int(_env("GGAL_MAX_FUTURES", "2")),
    caucion_days=int(_env("CAUCION_DAYS", "7")),
    caucion_short_days=int(_env("CAUCION_SHORT_DAYS", "1")),
    signal_threshold=float(_env("GGAL_SIGNAL_THRESHOLD", "0.02")),
    cauc_threshold=float(_env("CAUC_SIGNAL_POINTS", "0.5")),
    bond_ars=_env("CCL_BOND_ARS", "AL30"),
    bond_usd=_env("CCL_BOND_USD", "AL30C"),
    bond_mep=_env("MEP_BOND_USD", "AL30D"),
    bond_settlement=_env("CCL_BOND_SETTLEMENT", "24hs"),
    finnhub_key=os.environ.get("FINNHUB_KEY", ""),
    adr_symbol=_env("ADR_SYMBOL", _env("ALPACA_ADR_SYMBOL", "GGAL")),
    adr_ratio=float(_env("GGAL_ADR_RATIO", "10")),
    host=_env("HOST", "0.0.0.0"),
    port=int(_env("PORT", "8080")),
    log_level=_env("LOG_LEVEL", "info"),
    cors_origins=_env("CORS_ORIGINS", "*"),
)
