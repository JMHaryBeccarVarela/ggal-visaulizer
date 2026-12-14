"""
Datos públicos de la web de A3 Mercados para el futuro de caución (CAUC).

  - Serie diaria oficial del "valor de referencia" de la caución a 1 día
    (I.CAUCION): mediana ponderada por volumen de CAARS a T+1, se publica cada
    día hábil a las 17:05. Es lo que fija el contrato CAUC.
  - CAARS-$-001-K en vivo: la caución a 1 día de A3 durante la rueda.

Son los endpoints que usa la propia web (a3mercados.com.ar/info-de-mercado/
indices/tasa-caucion), sin usuario. No están documentados: si cambian, la API
oficial (api.matbarofex.com.ar, I.CAUCION / CAUC) da lo mismo con usuario gratis.

Corre en un thread propio, con pocas consultas: la serie cada 30 minutos y la
tasa en vivo una vez por minuto (solo con el feed activo).
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import date

import requests

log = logging.getLogger("a3")

_BASE = "https://a3mercados.com.ar/api/market-data"
_HEADERS = {"User-Agent": "Mozilla/5.0 (dashboard futuros)"}
_SERIES_EVERY = 30 * 60
_LIVE_EVERY = 60


class A3Client:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._series: dict[date, float] = {}   # fecha -> TNA % oficial
        self._projected: float | None = None     # fixing proyectado que publica A3
        self._series_ts = 0.0
        self._live: float | None = None          # CAARS en vivo (TNA %)
        self._live_ts = 0.0
        self._live_on = False
        self._thread: threading.Thread | None = None

    # ---------- lectura ----------
    def state(self) -> dict:
        with self._lock:
            return {
                "series": dict(self._series),
                "projected": self._projected,
                "live": self._live,
                "liveTs": self._live_ts * 1000 if self._live_ts else None,
            }

    # ---------- control ----------
    def start(self) -> None:
        """Arranca el thread (una sola vez). La serie se baja siempre."""
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._loop, name="a3", daemon=True)
        self._thread.start()

    def set_live(self, on: bool) -> None:
        self._live_on = on

    # ---------- fetch ----------
    def _fetch_series(self) -> None:
        r = requests.get(f"{_BASE}/indices/tasa-caucion", params={"range": "1y"},
                         headers=_HEADERS, timeout=15)
        r.raise_for_status()
        d = r.json()
        series = {
            date.fromisoformat(x["time"]): float(x["value"])
            for x in d.get("series", []) if x.get("value") is not None
        }
        snap = d.get("snapshot") or {}
        if snap.get("at") and snap.get("value") is not None:
            series[date.fromisoformat(snap["at"][:10])] = float(snap["value"])
        projected = (snap.get("extras") or {}).get("proyectedFixing")
        with self._lock:
            self._series = series
            self._projected = float(projected) if projected is not None else None
            self._series_ts = time.time()
        log.info("Serie caución A3: %d días, último %s", len(series), max(series) if series else "-")

    def _fetch_live(self) -> None:
        """Lee el primer snapshot del stream y se desconecta."""
        with requests.get(f"{_BASE}/stream", params={"streams": "Dashboard-rf-cau"},
                          headers=_HEADERS, stream=True, timeout=(5, 15)) as r:
            r.raise_for_status()
            event = None
            for raw in r.iter_lines(decode_unicode=True):
                if not raw:
                    continue
                if raw.startswith("event:"):
                    event = raw[6:].strip()
                elif raw.startswith("data:") and event == "snapshot":
                    data = json.loads(raw[5:]).get("data") or {}
                    for item in data.get("totals") or []:
                        if item.get("id") == "CAARS" and item.get("value"):
                            with self._lock:
                                self._live = float(item["value"])
                                self._live_ts = time.time()
                    return

    def _loop(self) -> None:
        last_live = 0.0
        while True:
            now = time.time()
            try:
                if now - self._series_ts > _SERIES_EVERY:
                    self._fetch_series()
            except Exception as e:  # noqa: BLE001
                log.warning("No se pudo bajar la serie de caución de A3: %s", e)
                self._series_ts = now - _SERIES_EVERY + 120  # reintenta en 2 min
            try:
                if self._live_on and now - last_live > _LIVE_EVERY:
                    last_live = now
                    self._fetch_live()
            except Exception as e:  # noqa: BLE001
                log.warning("No se pudo leer la caución en vivo de A3: %s", e)
            time.sleep(5)


a3 = A3Client()
