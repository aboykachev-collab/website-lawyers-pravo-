"""Локальное демонстрационное бюро. Запуск: python server.py"""
import base64
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal
from http import HTTPStatus
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen
from qrencoder import QRCode, QRErrorCorrectLevel


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DB = Path(os.environ.get("PRAVO_DB", ROOT / "data" / "pravo.sqlite3"))
PORT = int(os.environ.get("PRAVO_PORT", "8080"))
PUBLIC = os.environ.get("PRAVO_PUBLIC_URL", "").rstrip("/")
MODE = os.environ.get("PRAVO_PAYMENT_MODE", "demo")
SHOP = os.environ.get("YOOKASSA_SHOP_ID", "")
SECRET = os.environ.get("YOOKASSA_SECRET_KEY", "")
VAT = os.environ.get("YOOKASSA_VAT_CODE", "")
PASSWORD = os.environ.get("PRAVO_ADMIN_PASSWORD") or secrets.token_urlsafe(16)
SESSION_LIFE = 8 * 3600
LOGIN_LOCK = threading.Lock()
FAILURES = deque()
PROVIDER = "https://api.yookassa.ru/v3/payments"


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def require(condition, message, status=400):
    if not condition:
        raise Problem(status, message)


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@contextmanager
def database(write=False):
    connection = sqlite3.connect(DB, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        if write:
            connection.execute("BEGIN IMMEDIATE")
        yield connection
        connection.commit()
    finally:
        connection.close()


def initialize():
    if MODE not in ("demo", "yookassa"):
        raise SystemExit("PRAVO_PAYMENT_MODE должен быть demo или yookassa.")
    if MODE == "yookassa":
        parsed = urlsplit(PUBLIC)
        if not (SHOP and SECRET and parsed.scheme == "https" and parsed.hostname
                and not (parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment)):
            raise SystemExit("Для ЮKassa задайте ключ, shopId и HTTPS-адрес PRAVO_PUBLIC_URL без пути.")
        if VAT and VAT not in {str(i) for i in range(1, 13)}:
            raise SystemExit("Проверьте YOOKASSA_VAT_CODE.")
    DB.parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS settings (
                id INTEGER PRIMARY KEY CHECK(id=1), catalog TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, service_id TEXT NOT NULL,
                service_name TEXT NOT NULL, amount INTEGER NOT NULL, email TEXT NOT NULL,
                mode TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
                payload TEXT, provider_id TEXT UNIQUE, confirmation_url TEXT,
                checked_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        """)
        db.execute("BEGIN IMMEDIATE")
        if "method" not in {column["name"] for column in db.execute("PRAGMA table_info(orders)")}:
            db.execute("ALTER TABLE orders ADD COLUMN method TEXT NOT NULL DEFAULT 'card'")
        if not db.execute("SELECT 1 FROM settings").fetchone():
            seed = json.loads((ROOT / "seed.json").read_text(encoding="utf-8-sig"))
            db.execute("INSERT OR IGNORE INTO settings VALUES(1,?)", (encode(seed),))


def catalog(db):
    return json.loads(db.execute("SELECT catalog FROM settings WHERE id=1").fetchone()[0])


def line(value, maximum):
    require(isinstance(value, str) and 0 < len(value.strip()) <= maximum,
            "Проверьте длину и заполнение полей.")
    return value.strip()


def save_catalog(data):
    title = line(data.get("title"), 160)
    updates = data.get("services")
    articles = data.get("news")
    require(isinstance(updates, list) and isinstance(articles, list) and len(articles) <= 100,
            "Проверьте список услуг и новостей.")
    news = []
    for article in articles:
        require(isinstance(article, dict), "Проверьте формат новости.")
        item = {key: line(article.get(key), size) for key, size in
                (("id", 100), ("title", 250), ("body", 5000), ("date", 10), ("url", 2048))}
        parsed = urlsplit(item["url"])
        require(parsed.scheme == "https" and parsed.hostname and not parsed.username,
                "Укажите HTTPS-ссылку на источник новости.")
        try:
            date.fromisoformat(item["date"])
        except ValueError:
            raise Problem(400, "Укажите корректную дату новости.") from None
        news.append(item)
    require(len({item["id"] for item in news}) == len(news), "Идентификаторы новостей повторяются.")
    with database(True) as db:
        current = catalog(db)
        services = current["services"]
        prices = {}
        for item in updates:
            require(isinstance(item, dict) and isinstance(item.get("id"), str)
                    and type(item.get("price")) is int and 1 <= item["price"] <= 10000000,
                    "Цена должна быть целым числом от 1 до 10 000 000 рублей.")
            prices[item["id"]] = item["price"]
        require(set(prices) == {s["id"] for s in services} and len(updates) == len(services),
                "Обновите страницу и проверьте перечень услуг.")
        for service in services:
            service["price"] = prices[service["id"]]
        current.update(title=title, news=news)
        db.execute("UPDATE settings SET catalog=? WHERE id=1", (encode(current),))
    return {**current, "mode": MODE}


def order_row(db, order_id):
    row = db.execute("SELECT * FROM orders WHERE id=?", (order_id,)).fetchone()
    require(row, "Заказ не найден.", 404)
    return row


def summary(row, private=False):
    item = {"id": row["id"], "serviceName": row["service_name"], "amount": row["amount"],
            "mode": row["mode"], "status": row["status"], "confirmationUrl": row["confirmation_url"]}
    item["method"] = row["method"]
    if private:
        item.update(email=row["email"], createdAt=row["created_at"])
    elif row["method"] == "sbp" and row["mode"] == "demo" and row["status"] == "pending":
        qr = QRCode(None, QRErrorCorrectLevel.M)
        qr.addData(f"DEMO SBP / ORDER {row['id'].upper()} / {row['amount']} RUB / NO PAYMENT")
        qr.make()
        item["qr"] = qr.modules
    return item


def new_order(data):
    method = data.get("method", "card")
    require(method == "card" or (MODE == "demo" and method == "sbp"), "Способ оплаты недоступен.")
    email = line(data.get("email"), 254)
    require(re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email), "Введите корректную почту.")
    request_id = line(data.get("requestId"), 36)
    try:
        request_id = str(uuid.UUID(request_id))
    except ValueError:
        raise Problem(400, "Неверный идентификатор запроса.") from None
    with database(True) as db:
        row = db.execute("SELECT * FROM orders WHERE request_id=?", (request_id,)).fetchone()
        if row:
            require(row["service_id"] == data.get("serviceId") and row["email"] == email
                    and row["method"] == method and row["mode"] == MODE,
                    "Этот запрос уже относится к другому заказу.", 409)
        else:
            service = next((s for s in catalog(db)["services"] if s["id"] == data.get("serviceId")), None)
            require(service, "Услуга не найдена.", 404)
            order_id = uuid.uuid4().hex
            price = service["price"]
            price_obj = {"value": f"{price}.00", "currency": "RUB"}
            payload = {"amount": price_obj, "capture": True,
                       "confirmation": {"type": "redirect", "return_url": PUBLIC + "/?order=" + order_id},
                       "description": service["name"], "metadata": {"order_id": order_id},
                       "payment_method_data": {"type": "bank_card"}}
            if VAT:
                payload["receipt"] = {"customer": {"email": email}, "items": [
                    {"description": service["name"], "quantity": "1.00", "amount": price_obj,
                     "vat_code": int(VAT), "payment_mode": "full_prepayment", "payment_subject": "service"}]}
            db.execute("""INSERT INTO orders(id,request_id,service_id,service_name,amount,email,mode,
                       method,status,created_at,payload) VALUES(?,?,?,?,?,?,?,?,'pending',?,?)""",
                       (order_id, request_id, service["id"], service["name"], price, email, MODE, method,
                        datetime.now(timezone.utc).isoformat(), encode(payload) if MODE == "yookassa" else None))
            row = order_row(db, order_id)
    return reconcile(row)


def reconcile(row):
    if row["mode"] != "yookassa" or row["status"] != "pending":
        return row
    require(MODE == "yookassa", "Для проверки заказа подключите тот же магазин ЮKassa.", 503)
    token = base64.b64encode((SHOP + ":" + SECRET).encode()).decode()
    headers = {"Authorization": "Basic " + token}
    url, body = PROVIDER, None
    if row["provider_id"]:
        url += "/" + row["provider_id"]
    else:
        # A creation retry must use the same key and body within the provider's retention period.
        age = time.time() - datetime.fromisoformat(row["created_at"]).timestamp()
        require(age < 23 * 3600, "Требуется сверка заказа в кабинете ЮKassa.", 409)
        headers.update({"Idempotence-Key": row["id"], "Content-Type": "application/json"})
        body = row["payload"].encode()
    try:
        with urlopen(Request(url, data=body, headers=headers), timeout=8) as response:
            payment = json.load(response)
        amount = payment["amount"]
        status = payment["status"]
        pay_id = str(uuid.UUID(payment["id"]))
        link = (payment.get("confirmation") or {}).get("confirmation_url")
        require(payment.get("metadata", {}).get("order_id") == row["id"] and amount["currency"] == "RUB"
                and Decimal(amount["value"]) == row["amount"]
                and (not row["provider_id"] or row["provider_id"] == pay_id)
                and status in ("pending", "succeeded", "canceled")
                and (status != "succeeded" or payment.get("paid") is True)
                and (not link or urlsplit(link).scheme == "https"), "Ответ магазина требует проверки.", 502)
    except (HTTPError, URLError, OSError, KeyError, ValueError, ArithmeticError):
        raise Problem(502, "ЮKassa не подтвердила запрос. Проверьте доступ к магазину и повторите проверку.") from None
    with database(True) as db:
        db.execute("""UPDATE orders SET provider_id=?, status=?, confirmation_url=?, checked_at=?
                   WHERE id=? AND status='pending'""",
                   (pay_id, status, (link or row["confirmation_url"]) if status == "pending" else None,
                    int(time.time()), row["id"]))
        return order_row(db, row["id"])


class Handler(BaseHTTPRequestHandler):
    def log_request(self, code="-", size="-"):
        # Order URLs contain a private lookup token.
        pass

    def reply(self, status, data, kind="application/json; charset=utf-8", cookie=None):
        raw = data if isinstance(data, bytes) else encode(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(raw)

    def session_digest(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        token = cookies.get("pravo_admin")
        return hashlib.sha256(token.value.encode()).hexdigest() if token else ""

    def require_admin(self):
        with database() as db:
            ok = db.execute("SELECT 1 FROM sessions WHERE digest=? AND expires>?",
                            (self.session_digest(), time.time())).fetchone()
        require(ok, "Войдите в панель управления.", 401)

    def cookie(self, value, age):
        secure = "; Secure" if self.headers.get("Host", "").lower() == urlsplit(PUBLIC).netloc.lower() and PUBLIC.startswith("https://") else ""
        return f"pravo_admin={value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age={age}{secure}"

    def login(self, data):
        with LOGIN_LOCK:
            now = time.monotonic()
            while FAILURES and FAILURES[0] < now - 60:
                FAILURES.popleft()
            require(len(FAILURES) < 10, "Повторите вход через минуту.", 429)
            value = data.get("password")
            if not isinstance(value, str) or not hmac.compare_digest(value.encode(), PASSWORD.encode()):
                FAILURES.append(now)
                raise Problem(401, "Неверный пароль.")
        token = secrets.token_urlsafe(32)
        with database(True) as db:
            db.execute("DELETE FROM sessions WHERE expires<=? OR digest=?", (time.time(), self.session_digest()))
            db.execute("INSERT INTO sessions VALUES(?,?)",
                       (hashlib.sha256(token.encode()).hexdigest(), int(time.time()) + SESSION_LIFE))
        self.reply(200, {"ok": True}, cookie=self.cookie(token, SESSION_LIFE))

    def route(self):
        method = self.command
        host = self.headers.get("Host", "").lower()
        port = self.server.server_address[1]
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            allowed.update(["127.0.0.1", "localhost"])
        if PUBLIC:
            allowed.add(urlsplit(PUBLIC).netloc.lower())
        require(host in allowed, "Неизвестный адрес сайта.", 403)
        path = unquote(urlsplit(self.path).path)
        data = {}
        if method in ("POST", "PUT"):
            origin = self.headers.get("Origin")
            require(not origin or origin in {"http://" + host, "https://" + host}, "Недопустимый источник запроса.", 403)
            require(self.headers.get_content_type() == "application/json", "Ожидается JSON.", 415)
            size = int(self.headers.get("Content-Length", 0))
            require(0 <= size <= 2_000_000, "Слишком большой запрос.", 413)
            data = json.loads(self.rfile.read(size))
            require(isinstance(data, dict), "Ожидается объект JSON.")
        if path == "/api/catalog" and method == "GET":
            with database() as db:
                return self.reply(200, {**catalog(db), "mode": MODE})
        if path == "/api/orders" and method == "POST":
            return self.reply(200, summary(new_order(data)))
        match = re.fullmatch(r"/api/orders/([a-f0-9]{32})(/demo)?", path)
        if match:
            order_id, demo = match.groups()
            if method == "GET" and not demo:
                with database() as db:
                    row = order_row(db, order_id)
                return self.reply(200, summary(reconcile(row)))
            if method == "POST" and demo:
                outcome = data.get("outcome")
                require(outcome in ("succeeded", "canceled"), "Выберите результат операции.")
                with database(True) as db:
                    row = order_row(db, order_id)
                    require(row["mode"] == "demo", "Требуется подтверждение ЮKassa.", 409)
                    require(row["status"] in ("pending", outcome), "Операция уже завершена.", 409)
                    db.execute("UPDATE orders SET status=? WHERE id=?", (outcome, order_id))
                    result = summary(order_row(db, order_id))
                return self.reply(200, result)
        if path == "/api/admin/login" and method == "POST":
            return self.login(data)
        if path.startswith("/api/admin/"):
            self.require_admin()
            if path == "/api/admin/logout" and method == "POST":
                with database(True) as db:
                    db.execute("DELETE FROM sessions WHERE digest=?", (self.session_digest(),))
                return self.reply(200, {"ok": True}, cookie=self.cookie("", 0))
            if path == "/api/admin/catalog" and method == "PUT":
                return self.reply(200, save_catalog(data))
            if path == "/api/admin/state" and method == "GET":
                with database() as db:
                    result = {**catalog(db), "mode": MODE, "orders": [summary(r, True) for r in
                              db.execute("SELECT * FROM orders ORDER BY created_at DESC")]}
                return self.reply(200, result)
        if method == "GET" and not path.startswith("/api/"):
            name = {"/": "index.html", "/admin": "admin.html", "/admin/": "admin.html"}.get(path, path.lstrip("/"))
            if name.startswith("static/"):
                name = name[len("static/"):]
            asset = (STATIC / name).resolve()
            require(STATIC.resolve() in asset.parents and asset.is_file(), "Страница не найдена.", 404)
            kind = mimetypes.guess_type(asset.name)[0] or "application/octet-stream"
            return self.reply(200, asset.read_bytes(), kind)
        raise Problem(404, "Адрес не найден.")

    def dispatch(self):
        try:
            self.route()
        except Problem as exc:
            self.reply(exc.status, {"error": str(exc), "message": str(exc)})
        except (ValueError, UnicodeError):
            self.reply(400, {"error": "Проверьте формат данных.", "message": "Проверьте формат данных."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.log_error("Internal error processing %s", self.command)
            self.reply(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Ошибка сервера.", "message": "Ошибка сервера."})

    do_GET = do_POST = do_PUT = dispatch


def poll_payments():
    # Refresh pending payments even when the customer closes the provider's tab.
    while True:
        time.sleep(10)
        with database() as db:
            # Also recover the provider ID if the first creation response was lost.
            cutoff = datetime.fromtimestamp(time.time() - 23 * 3600, timezone.utc).isoformat()
            rows = db.execute("""SELECT * FROM orders WHERE mode='yookassa' AND status='pending'
                               AND (provider_id IS NOT NULL OR created_at>?)
                               AND checked_at<? ORDER BY checked_at LIMIT 8""",
                              (cutoff, time.time() - 25)).fetchall()
        for row in rows:
            try:
                reconcile(row)
            except Problem:
                with database(True) as db:
                    db.execute("UPDATE orders SET checked_at=? WHERE id=?", (int(time.time()), row["id"]))


if __name__ == "__main__":
    initialize()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Бюро права: http://127.0.0.1:{server.server_port}/", flush=True)
    if not os.environ.get("PRAVO_ADMIN_PASSWORD"):
        print(f"Пароль администратора: {PASSWORD}", flush=True)
    if MODE == "yookassa":
        threading.Thread(target=poll_payments, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
