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

Futuros CAUC: Veta no lista todos los vencimientos en Primary (falta DIC26 y
ENE27), así que se toman del visor público de A3 (visordeprecios.a3mercados.
com.ar, usuario invitado), por websocket y solo con el feed activo.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import date

import requests
import websocket

log = logging.getLogger("a3")

_BASE = "https://a3mercados.com.ar/api/market-data"
_HEADERS = {"User-Agent": "Mozilla/5.0 (dashboard futuros)"}
_SERIES_EVERY = 30 * 60
_LIVE_EVERY = 60
_VISOR = "https://visordeprecios.a3mercados.com.ar"
_VISOR_WS = "wss://visordeprecios.a3mercados.com.ar/ws?session_id=&conn_id="


def _f(x: str) -> float | None:
    try:
        return float(x) if x not in ("", None) else None
    except ValueError:
        return None


def _parse_md(tick: str) -> dict | None:
    """'M:id|seq|bidSz|bid|ask|askSz|last|lastTime|vol|monto|?|open|high|low|OI|settle|fecha|cierre|fecha|...'"""
    f = tick[2:].split("|")
    if len(f) < 15:
        return None
    return {
        "id": f[0],
        "bidSize": _f(f[2]), "bid": _f(f[3]), "ask": _f(f[4]), "askSize": _f(f[5]),
        "last": _f(f[6]), "volume": _f(f[8]),
        "open": _f(f[11]), "high": _f(f[12]), "low": _f(f[13]), "openInterest": _f(f[14]),
        "settlement": _f(f[15]) if len(f) > 15 else None,
        "prevClose": _f(f[17]) if len(f) > 17 else None,
    }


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
        # Futuros CAUC del visor: id -> {symbol, maturityDate}, y id -> cotización
        self._cauc_ref: dict[str, dict] = {}
        self._cauc_md: dict[str, dict] = {}
        self._cauc_ts: dict[str, float] = {}
        self._ws_thread: threading.Thread | None = None

    # ---------- lectura ----------
    def state(self) -> dict:
        with self._lock:
            return {
                "series": dict(self._series),
                "projected": self._projected,
                "live": self._live,
                "liveTs": self._live_ts * 1000 if self._live_ts else None,
            }

    def cauc_futures(self) -> list[dict]:
        """Cotizaciones de los futuros CAUC del visor (forma de Store._summary)."""
        with self._lock:
            out = []
            for i, ref in self._cauc_ref.items():
                q = self._cauc_md.get(i)
                if not q:
                    continue
                out.append({**ref, **{k: v for k, v in q.items() if k != "id"},
                            "ts": self._cauc_ts.get(i, 0) * 1000})
            return out

    # ---------- control ----------
    def start(self) -> None:
        """Arranca el thread (una sola vez). La serie se baja siempre."""
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._loop, name="a3", daemon=True)
        self._thread.start()
        self._ws_thread = threading.Thread(target=self._visor_loop, name="a3-visor", daemon=True)
        self._ws_thread.start()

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

    def _fetch_cauc_ref(self) -> None:
        r = requests.get(f"{_VISOR}/api/v2/ref-data", headers=_HEADERS, timeout=30)
        r.raise_for_status()
        data = r.json()
        items = data if isinstance(data, list) else (
            data.get("securities") or data.get("instruments") or data.get("data") or []
        )
        ref = {}
        for it in items:
            sym = it.get("symbol") or ""
            if sym.startswith("CAUC/") and it.get("id"):
                ref[it["id"]] = {"symbol": sym, "maturityDate": it.get("maturityDate")}
        with self._lock:
            self._cauc_ref = ref
        log.info("Visor A3: futuros CAUC %s", sorted(v["symbol"] for v in ref.values()))

    def _visor_loop(self) -> None:
        """Websocket del visor público de A3, solo con el feed activo."""
        while True:
            if not self._live_on:
                time.sleep(5)
                continue
            try:
                if not self._cauc_ref:
                    self._fetch_cauc_ref()
                ids = list(self._cauc_ref)
                if not ids:
                    time.sleep(600)
                    continue
                s = requests.Session()
                s.headers.update(_HEADERS)
                s.get(f"{_VISOR}/api/v2/profile", timeout=15)
                cookie = "; ".join(f"{k}={v}" for k, v in s.cookies.items())
                ws = websocket.create_connection(
                    _VISOR_WS, header=[f"User-Agent: {_HEADERS['User-Agent']}", f"Origin: {_VISOR}"],
                    cookie=cookie, timeout=30,
                )
                ws.send(json.dumps({"_req": "S", "topicType": "md",
                                    "topics": [f"md.{i}" for i in ids], "replace": False}))
                log.info("Visor A3 conectado (%d CAUC)", len(ids))
                while self._live_on:
                    try:
                        msg = ws.recv()
                    except websocket.WebSocketTimeoutException:
                        ws.send("ping")
                        continue
                    if not msg or msg[0] != "[":
                        continue
                    for tick in json.loads(msg):
                        if isinstance(tick, str) and tick.startswith("M:"):
                            q = _parse_md(tick)
                            if q and q["id"] in self._cauc_ref:
                                with self._lock:
                                    self._cauc_md[q["id"]] = q
                                    self._cauc_ts[q["id"]] = time.time()
                ws.close()
            except Exception as e:  # noqa: BLE001
                log.warning("Visor A3: %s", e)
                time.sleep(30)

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
