import json
import re
from dataclasses import dataclass, field
from getpass import getpass
from pathlib import Path
from secrets import token_urlsafe
from tempfile import NamedTemporaryFile
from time import monotonic
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def valid_token(token):
    return isinstance(token, str) and re.fullmatch(r"[0-9]{1,20}:[A-Za-z0-9_-]{20,100}", token) is not None


def private_chat_id(value):
    return type(value) is int and 0 < value < 2**52


@dataclass(frozen=True)
class TelegramSettings:
    bot_token: str = field(repr=False)
    chat_id: int

    @classmethod
    def load(cls, path):
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or not valid_token(data.get("bot_token")):
            raise ValueError("Token de bot inválido")
        if not private_chat_id(data.get("chat_id")):
            raise ValueError("Identificador de chat privado inválido")
        return cls(data["bot_token"], data["chat_id"])

    def save(self, path):
        data = {"bot_token": self.bot_token, "chat_id": self.chat_id}
        with NamedTemporaryFile(dir=path.parent, prefix=".telegram-", suffix=".tmp", delete=False) as handle:
            temporary = Path(handle.name)
        try:
            temporary.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


class TelegramError(Exception):
    def __init__(self, code, retry_after=None):
        self.code = code
        self.retry_after = retry_after if type(retry_after) is int and retry_after > 0 else None
        super().__init__(f"Código de Telegram {code}")


def telegram_call(token, method, payload, timeout=8):
    request = Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            body = json.load(response)
    except HTTPError as exc:
        retry_after = None
        with exc:
            if exc.code == 429:
                try:
                    retry_after = json.load(exc)["parameters"]["retry_after"]
                except (OSError, KeyError, TypeError, ValueError):
                    pass
        raise TelegramError(exc.code, retry_after) from None
    if not isinstance(body, dict):
        raise ValueError("Respuesta inesperada de Telegram")
    if body.get("ok") is not True:
        code = body.get("error_code")
        if type(code) is int:
            parameters = body.get("parameters")
            retry_after = parameters.get("retry_after") if isinstance(parameters, dict) else None
            raise TelegramError(code, retry_after)
        raise ValueError("Respuesta inesperada de Telegram")
    return body.get("result")


def wait_for_private_chat(token, code, seconds=180):
    deadline = monotonic() + seconds
    offset = 0
    while (remaining := deadline - monotonic()) > 0:
        updates = telegram_call(token, "getUpdates", {
            "offset": offset,
            "timeout": max(1, min(10, int(remaining))),
            "allowed_updates": ["message"],
        }, timeout=min(15, remaining + 3))
        if not isinstance(updates, list):
            raise ValueError("Respuesta inesperada al consultar el chat")
        for update in updates:
            offset = max(offset, update["update_id"] + 1)
            message = update.get("message")
            if not message or message.get("text") != f"/start {code}":
                continue
            chat = message.get("chat", {})
            sender = message.get("from", {})
            chat_id = chat.get("id")
            if chat.get("type") == "private" and private_chat_id(chat_id) and sender.get("id") == chat_id:
                return chat_id
    return None


def pair_telegram(path):
    token = getpass("Pega el token de @BotFather (la entrada queda oculta): ").strip()
    if not valid_token(token):
        print("Revisa el formato del token de @BotFather.")
        return 1
    try:
        bot = telegram_call(token, "getMe", {})
        username = bot.get("username", "") if isinstance(bot, dict) else ""
        if not re.fullmatch(r"[A-Za-z0-9_]{5,32}", username):
            print("Telegram no devolvió un nombre de bot válido.")
            return 1
        code = f"motor_{token_urlsafe(12)}"
        print(f"En tu cuenta de Telegram, abre https://t.me/{username}?start={code} y pulsa Iniciar.")
        print(f"También puedes enviar /start {code} en el chat privado de @{username}.")
        print("Esperando tu mensaje durante tres minutos…", flush=True)
        chat_id = wait_for_private_chat(token, code)
    except TelegramError as exc:
        messages = {
            401: "Telegram rechazó el token. Copia el token del bot desde @BotFather.",
            404: "Revisa el token del bot en @BotFather.",
            409: "Otro programa está recibiendo mensajes de ese bot. Usa un bot dedicado a Motor Monitor.",
        }
        print(messages.get(exc.code, f"Telegram rechazó la vinculación. Código {exc.code}."))
        return 1
    except (OSError, ValueError, KeyError, TypeError):
        print("No se pudo comprobar el chat. Revisa la conexión e inténtalo de nuevo.")
        return 1
    if chat_id is None:
        print("Se agotó el tiempo de vinculación. Ejecuta el comando otra vez para obtener un enlace nuevo.")
        return 1
    try:
        TelegramSettings(token, chat_id).save(path)
    except OSError:
        print("No se pudo guardar telegram.local.json en la carpeta del proyecto.")
        return 1
    print(f"Telegram vinculado con @{username}. Reinicia Motor Monitor y prueba el envío en Modo demo.")
    return 0
