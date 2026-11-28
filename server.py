from __future__ import annotations

import argparse
import json
import socket
import webbrowser
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from time import monotonic, sleep
from uuid import UUID

from telegram_notifications import TelegramError, TelegramSettings, pair_telegram, telegram_call


ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "telegram.local.json"
DASHBOARD_PATH = "/panel-telegram/"
DASHBOARD_URL = "http://127.0.0.1:8765" + DASHBOARD_PATH
BOGOTA_TIME = timezone(timedelta(hours=-5))
COOLDOWN_SECONDS = {"serial": 60, "demo": 3, "test": 3}
EVENT_TTL_SECONDS = 600
TELEGRAM_SEND_INTERVAL = 1.05
FAULT_LABELS = {
    "temperature": {"warning": "Temperatura moderada", "danger": "Temperatura fuera de rango"},
    "vibration": {"warning": "Vibración moderada", "danger": "Vibración fuera de rango"},
    "signal": {"warning": "Señal USB interrumpida"},
}
SIGNAL_LABELS = {
    "temperature": "Temperatura",
    "vibration": "Vibración",
    "signal": "Señal USB",
}
LEVEL_EMOJI = {"danger": "🔴", "warning": "🟡", "good": "🟢"}
SOURCE_KEYS = {
    "serial": {"temperature", "vibration", "signal"},
    "demo": {"temperature", "vibration"},
}


@dataclass(frozen=True)
class MotorReadings:
    temperature: float | None
    vibration: float | None

    @classmethod
    def from_json(cls, data):
        keys = ("temperature", "vibration")
        if not isinstance(data, dict) or any(key not in data for key in keys):
            raise ValueError("Faltan las lecturas del motor")
        temperature, vibration = (data[key] for key in keys)
        measurements = ((temperature, -55, 125), (vibration, 0, 1000))
        if any(value is not None and (type(value) not in (int, float) or not low <= value <= high)
               for value, low, high in measurements):
            raise ValueError("Lectura de sensor inválida")
        return cls(temperature, vibration)

    def message_lines(self):
        def display(value, unit, decimals):
            if value is None:
                return "Sin lectura"
            return f"{value:.{decimals}f}".replace(".", ",") + f" {unit}"

        return [
            f"Temperatura · {display(self.temperature, '°C', 2)}",
            f"Vibración · {display(self.vibration, 'g', 4)}",
        ]


@dataclass(frozen=True)
class Alert:
    source: str
    faults: tuple[tuple[str, str], ...]
    sample: MotorReadings | None
    timestamp: int
    recovered: tuple[str, ...] = ()
    event_id: str | None = None

    @classmethod
    def from_json(cls, data):
        if not isinstance(data, dict):
            raise ValueError("Se esperaba un evento del motor")
        source, faults, sample, timestamp = (data.get(key) for key in ("source", "faults", "sample", "timestamp"))
        if source not in ("serial", "demo"):
            raise ValueError("Origen inválido")
        allowed = SOURCE_KEYS[source]
        by_signal = cls.parse_signals(faults, source, allowed)
        changes = cls.parse_signals(data.get("changes", faults), source, allowed, allow_recovery=True)
        if not changes:
            raise ValueError("Faltan los cambios de estado")
        for key, tone in changes.items():
            if tone == "good":
                if key in by_signal:
                    raise ValueError("Una señal restablecida continúa en alerta")
            elif by_signal.get(key) != tone:
                raise ValueError("El cambio de gravedad no coincide con las señales activas")
        now = datetime.now(timezone.utc).timestamp() * 1000
        if type(timestamp) is not int or not now - 300_000 <= timestamp <= now + 300_000:
            raise ValueError("Hora fuera de la ventana de cinco minutos")
        event_id = data.get("event_id")
        if event_id is not None and (not isinstance(event_id, str) or str(UUID(event_id)) != event_id):
            raise ValueError("Identificador de evento inválido")
        last_readings = None if sample is None and by_signal.keys() == {"signal"} and changes == by_signal else MotorReadings.from_json(sample)
        ordered = tuple(sorted(by_signal.items(), key=lambda item: (item[1] != "danger", item[0])))
        recovered = tuple(sorted(key for key, tone in changes.items() if tone == "good"))
        return cls(source, ordered, last_readings, timestamp, recovered, event_id)

    @staticmethod
    def parse_signals(signals, source, allowed, allow_recovery=False):
        if not isinstance(signals, list) or len(signals) > len(allowed):
            raise ValueError("Lista de señales inválida")
        by_signal = {}
        for fault in signals:
            if not isinstance(fault, dict):
                raise ValueError("Señal inválida")
            key, tone = fault.get("key"), fault.get("tone")
            if not isinstance(key, str) or key not in allowed or key in by_signal or not isinstance(tone, str):
                raise ValueError("Señal o nivel inválido")
            recovery = allow_recovery and tone == "good"
            if not recovery and (tone not in FAULT_LABELS[key]
                                 or (source == "serial" and key == "temperature" and tone == "warning")):
                raise ValueError("Señal o nivel inválido")
            by_signal[key] = tone
        return by_signal

    @classmethod
    def test(cls):
        return cls(
            "test", (("temperature", "danger"),), MotorReadings(36.5, 1.85),
            int(datetime.now(timezone.utc).timestamp() * 1000),
        )

    def telegram_headlines(self):
        if self.recovered:
            restored = " + ".join(SIGNAL_LABELS[key] for key in self.recovered)
            yield f"{LEVEL_EMOJI['good']} ESTABILIZADO · {restored}"
            if self.faults:
                remaining = " + ".join(f"{LEVEL_EMOJI[tone]} {FAULT_LABELS[key][tone]}" for key, tone in self.faults)
                yield f"Siguen activas · {remaining}"
            return
        highest = "danger" if any(tone == "danger" for _, tone in self.faults) else "warning"
        level = "PRUEBA" if self.source == "test" else ("ALERTA" if highest == "danger" else "ADVERTENCIA")
        causes = " + ".join(
            (LEVEL_EMOJI[tone] + " " if tone != highest else "") + FAULT_LABELS[key][tone]
            for key, tone in self.faults
        )
        yield f"{LEVEL_EMOJI[highest]} {level} · {causes}"

    def telegram_text(self):
        received = datetime.fromtimestamp(self.timestamp / 1000, BOGOTA_TIME)
        source = "ESP32" if self.source == "serial" else "SIMULACIÓN"
        lines = [*self.telegram_headlines(), f"Motor Monitor · {source}", ""]
        if self.sample is None:
            lines.append("Parámetros del motor sin lectura disponible.")
        else:
            last = any(key == "signal" for key, _ in self.faults)
            lines.append("Parámetros del motor" + (" · Última lectura" if last else ""))
            lines.extend(self.sample.message_lines())
        lines.append(received.strftime("%d/%m/%Y %H:%M:%S · Bogotá"))
        return "\n".join(lines)


class Telegram:
    def __init__(self, settings, status="unconfigured"):
        self.settings = settings
        self.status = "ready" if settings is not None else status
        self.last_attempt = {}
        self.lock = Lock()
        self.next_send_at = 0

    def deliver(self, alert):
        payload = {"chat_id": self.settings.chat_id, "text": alert.telegram_text()}
        for attempt in range(2):
            delay = self.next_send_at - monotonic()
            if delay > 30:
                raise TelegramError(429)
            if delay > 0:
                sleep(delay)
            self.next_send_at = monotonic() + TELEGRAM_SEND_INTERVAL
            try:
                return telegram_call(self.settings.bot_token, "sendMessage", payload)
            except TelegramError as error:
                if error.code != 429:
                    raise
                retry_after = error.retry_after or 1
                self.next_send_at = max(self.next_send_at, monotonic() + retry_after + 0.05)
                if attempt or retry_after > 30:
                    raise

    def send(self, alert):
        if self.settings is None:
            return HTTPStatus.SERVICE_UNAVAILABLE, {"status": self.status}
        if alert.event_id:
            key = (alert.source, alert.event_id)
            ttl = EVENT_TTL_SECONDS
        elif alert.recovered:
            key = (alert.source, alert.timestamp, alert.faults, alert.recovered)
            ttl = EVENT_TTL_SECONDS
        else:
            key = (alert.source, alert.faults)
            ttl = COOLDOWN_SECONDS[alert.source]
        with self.lock:
            now = monotonic()
            self.last_attempt = {event: expiry for event, expiry in self.last_attempt.items() if expiry > now}
            if key in self.last_attempt:
                return HTTPStatus.OK, {"status": "suppressed"}
            # A timeout can occur after Telegram accepts the message.
            self.last_attempt[key] = now + ttl
            try:
                message = self.deliver(alert)
            except TelegramError as exc:
                return HTTPStatus.BAD_GATEWAY, {"status": "rejected", "code": exc.code}
            except (OSError, ValueError):
                return HTTPStatus.BAD_GATEWAY, {"status": "unconfirmed"}
        if isinstance(message, dict) and type(message.get("message_id")) is int:
            return HTTPStatus.OK, {"status": "accepted"}
        return HTTPStatus.BAD_GATEWAY, {"status": "unconfirmed"}


class DashboardHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT / "dashboard", **kwargs)

    def local_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_head(self):
        if self.path.partition("?")[0] in ("/", "/index.html"):
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", DASHBOARD_PATH)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        del self.headers["If-Modified-Since"]
        return super().send_head()

    def translate_path(self, path):
        if path.startswith(DASHBOARD_PATH):
            path = path[len(DASHBOARD_PATH) - 1:]
        return super().translate_path(path)

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.local_host():
            self.send_error(HTTPStatus.FORBIDDEN)
        elif self.path == "/api/telegram":
            self.send_json(HTTPStatus.OK, {"status": self.server.telegram.status})
        else:
            super().do_GET()

    def do_POST(self):
        if not self.local_host() or self.headers.get("Origin") != f'http://{self.headers["Host"]}':
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if self.path == "/api/telegram/test":
            if self.headers.get("Content-Length", "0") != "0":
                self.send_json(HTTPStatus.BAD_REQUEST, {"status": "invalid_alert"})
                return
            self.send_json(*self.server.telegram.send(Alert.test()))
            return
        if self.path != "/api/telegram/alerts":
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        if self.headers.get_content_type() != "application/json":
            self.send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"status": "invalid_alert"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 1024:
                raise ValueError("Tamaño inválido")
            self.connection.settimeout(8)
            alert = Alert.from_json(json.loads(self.rfile.read(size)))
        except (OSError, ValueError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"status": "invalid_alert"})
            return
        self.send_json(*self.server.telegram.send(alert))


class DashboardServer(ThreadingHTTPServer):
    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.allow_reuse_address = False
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    parser = argparse.ArgumentParser(description="Servidor local de Motor Monitor.")
    parser.add_argument("--vincular-telegram", action="store_true", help="Vincula un chat privado de Telegram.")
    parser.add_argument("--abrir", action="store_true", help="Abre el panel en una pestaña nueva.")
    options = parser.parse_args()
    if options.vincular_telegram:
        try:
            return pair_telegram(CONFIG_PATH)
        except (KeyboardInterrupt, EOFError):
            print("\nVinculación cancelada.")
            return 1
    try:
        telegram = Telegram(TelegramSettings.load(CONFIG_PATH))
    except FileNotFoundError:
        telegram = Telegram(None)
    except (OSError, ValueError):
        print("Revisa el archivo telegram.local.json.", flush=True)
        telegram = Telegram(None, status="invalid_config")
    try:
        server = DashboardServer(("127.0.0.1", 8765), DashboardHandler)
    except OSError as error:
        print(f"No se pudo abrir el puerto 8765. Si ya tienes una instancia de Motor Monitor, ciérrala e inténtalo de nuevo. ({error})", flush=True)
        return 1
    with server:
        server.telegram = telegram
        print(f"Motor Monitor disponible en {DASHBOARD_URL}", flush=True)
        if telegram.status == "ready":
            print("Telegram vinculado.", flush=True)
        else:
            print("Para vincular Telegram, ejecuta python server.py --vincular-telegram.", flush=True)
        if options.abrir:
            webbrowser.open_new_tab(DASHBOARD_URL)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
