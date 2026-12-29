"""SQLite storage for the Wi-Fi intruder detector.

This is the only file that contains SQL. The web app uses it, and the network
scanner and the Arduino bridge use it too.

All times are Unix timestamps in seconds.
"""
import os
import re
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(os.environ.get("WIFI_GUARD_DB", Path(__file__).parent / "data" / "wifi_guard.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
    mac          TEXT PRIMARY KEY,
    ip           TEXT NOT NULL DEFAULT '',
    hostname     TEXT NOT NULL DEFAULT '',
    name         TEXT NOT NULL DEFAULT '',
    trusted      INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1)),
    first_seen   INTEGER NOT NULL,
    last_seen    INTEGER NOT NULL,
    connected_at INTEGER NOT NULL          -- start of the current connection
);
CREATE TABLE IF NOT EXISTS alerts (
    id          INTEGER PRIMARY KEY,
    mac         TEXT NOT NULL REFERENCES devices(mac),
    ip          TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'trusted', 'dismissed')),
    silenced    INTEGER NOT NULL DEFAULT 0 CHECK (silenced IN (0, 1)),
    resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);
CREATE INDEX IF NOT EXISTS idx_alerts_mac ON alerts(mac, created_at);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
"""

DEFAULT_SETTINGS = {
    "scan_interval": 30,   # seconds between two scans
    "buzzer_enabled": 1,   # 0 = red LED only
    "last_scan": 0,        # written by the scanner
    "test_until": 0,       # "Test alarm" button: alarm forced on until this time
}
MIN_SCAN_INTERVAL = 10
MAX_SCAN_INTERVAL = 3600
TEST_SECONDS = 5


@contextmanager
def connect():
    """Open a connection, commit on success, roll back on error, always close."""
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    try:
        with con:
            yield con
    finally:
        con.close()


def init_db():
    """Create the tables if needed. Safe to call every time a program starts."""
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with connect() as con:
        # WAL lets the web app read while the scanner writes.
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript(SCHEMA)
        con.executemany("INSERT OR IGNORE INTO settings VALUES (?, ?)", DEFAULT_SETTINGS.items())


def normalize_mac(mac):
    """'aa-bb-cc-dd-ee-ff' -> 'AA:BB:CC:DD:EE:FF'. Raises ValueError if invalid."""
    digits = re.sub(r"[:\-.]", "", str(mac).strip())
    if not re.fullmatch(r"[0-9A-Fa-f]{12}", digits):
        raise ValueError(f"Invalid MAC address: {mac!r}")
    digits = digits.upper()
    return ":".join(digits[i:i + 2] for i in range(0, 12, 2))


# --------------------------------------------------------------- settings

def get_settings():
    with connect() as con:
        return {r["key"]: r["value"] for r in con.execute("SELECT key, value FROM settings")}


def set_setting(key, value):
    if key not in DEFAULT_SETTINGS:
        raise KeyError(key)
    with connect() as con:
        con.execute("UPDATE settings SET value = ? WHERE key = ?", (int(value), key))


def offline_after(settings):
    """A device is offline once it has missed about three scans."""
    return max(90, 3 * settings["scan_interval"])


# ------------------------------------------- used by the network scanner

def get_trusted_macs():
    with connect() as con:
        return {r["mac"] for r in con.execute("SELECT mac FROM devices WHERE trusted = 1")}


def save_device(mac, ip="", hostname=""):
    """Record that a device was seen just now. New devices start as unknown."""
    mac, now = normalize_mac(mac), int(time.time())
    cutoff = now - offline_after(get_settings())
    with connect() as con:
        con.execute(
            """INSERT INTO devices (mac, ip, hostname, first_seen, last_seen, connected_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(mac) DO UPDATE SET
                   ip = excluded.ip,
                   hostname = CASE WHEN excluded.hostname <> '' THEN excluded.hostname
                                   ELSE hostname END,
                   connected_at = CASE WHEN last_seen < ? THEN excluded.last_seen
                                       ELSE connected_at END,
                   last_seen = excluded.last_seen""",
            (mac, ip or "", (hostname or "")[:100], now, now, now, cutoff),
        )


def create_alert(mac, ip=""):
    """Raise an alert for an unknown device that was just saved with save_device().

    Can be called on every scan: it creates one alert per connection, so a device
    that stays connected does not produce a new alert every 30 seconds.
    Returns the alert id, or None if nothing was created.
    """
    mac = normalize_mac(mac)
    with connect() as con:
        cur = con.execute(
            """INSERT INTO alerts (mac, ip, created_at)
               SELECT d.mac, ?, ? FROM devices d
               WHERE d.mac = ? AND d.trusted = 0
                 AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.mac = d.mac
                                 AND (a.status = 'open' OR a.created_at >= d.connected_at))""",
            (ip or "", int(time.time()), mac),
        )
        return cur.lastrowid if cur.rowcount == 1 else None


def finish_scan():
    """Call at the end of every successful scan, so the dashboard knows it is alive."""
    set_setting("last_scan", time.time())


# --------------------------------------------- used by the Arduino bridge

def get_alarm_state():
    """What the hardware should do now: {'red': bool, 'green': bool, 'buzzer': bool}."""
    settings = get_settings()
    with connect() as con:
        row = con.execute(
            "SELECT COUNT(*) AS open, COALESCE(SUM(silenced = 0), 0) AS loud "
            "FROM alerts WHERE status = 'open'").fetchone()
    testing = settings["test_until"] > time.time()
    red = testing or row["open"] > 0
    buzzer = testing or (row["loud"] > 0 and bool(settings["buzzer_enabled"]))
    return {"red": red, "green": not red, "buzzer": buzzer}


# ----------------------------------------------------- used by the web app

def trust_device(mac, name=""):
    """Approve a device and close its open alerts. Returns False if it is not known."""
    mac = normalize_mac(mac)
    with connect() as con:
        found = con.execute("UPDATE devices SET trusted = 1, name = ? WHERE mac = ?",
                            (name, mac)).rowcount
        con.execute("UPDATE alerts SET status = 'trusted', resolved_at = ? "
                    "WHERE mac = ? AND status = 'open'", (int(time.time()), mac))
    return bool(found)


def untrust_device(mac):
    """Remove approval. If the device is connected, the next scan raises an alert."""
    with connect() as con:
        # +1 s so that an alert raised in this same second does not block the new one.
        return bool(con.execute(
            "UPDATE devices SET trusted = 0, connected_at = ? WHERE mac = ? AND trusted = 1",
            (int(time.time()) + 1, normalize_mac(mac))).rowcount)


def dismiss_alert(alert_id):
    """Close an alert but keep the device unknown: it alerts again if it reconnects."""
    with connect() as con:
        return bool(con.execute(
            "UPDATE alerts SET status = 'dismissed', resolved_at = ? "
            "WHERE id = ? AND status = 'open'", (int(time.time()), alert_id)).rowcount)


def silence_alarm():
    """Stop the buzzer for current alerts. A new intruder makes it sound again."""
    with connect() as con:
        con.execute("UPDATE alerts SET silenced = 1 WHERE status = 'open'")


def test_alarm():
    set_setting("test_until", time.time() + TEST_SECONDS)


def list_devices():
    cutoff = time.time() - offline_after(get_settings())
    with connect() as con:
        rows = con.execute("SELECT * FROM devices ORDER BY trusted, last_seen DESC, mac").fetchall()
    devices = []
    for r in rows:
        d = dict(r)
        d["trusted"] = bool(d["trusted"])
        d["online"] = d["last_seen"] >= cutoff
        # Phones often use a random address per network; bit 2 of the first byte marks it.
        d["random_mac"] = bool(int(d["mac"][:2], 16) & 2)
        devices.append(d)
    devices.sort(key=lambda d: (d["trusted"], not d["online"]))
    return devices


def list_alerts(limit=50):
    with connect() as con:
        return [dict(r) for r in con.execute(
            """SELECT a.*, d.name, d.hostname FROM alerts a JOIN devices d USING (mac)
               ORDER BY a.status = 'open' DESC, a.created_at DESC, a.id DESC LIMIT ?""", (limit,))]


def alerts_per_day(days=14):
    """[{'day': '2026-01-31', 'count': 2}, ...], oldest first, including empty days."""
    with connect() as con:
        return [dict(r) for r in con.execute(
            """WITH RECURSIVE span(n) AS (SELECT ? - 1 UNION ALL SELECT n - 1 FROM span WHERE n > 0),
                    calendar AS (SELECT date('now', 'localtime', '-' || n || ' days') AS day FROM span),
                    counts AS (SELECT date(created_at, 'unixepoch', 'localtime') AS day,
                                      COUNT(*) AS n FROM alerts GROUP BY 1)
               SELECT calendar.day, COALESCE(counts.n, 0) AS count
               FROM calendar LEFT JOIN counts USING (day) ORDER BY calendar.day""", (days,))]


# ------------------------------------------------------------------ users

def set_user(username, password_hash):
    """Create a user, or change the password of an existing one."""
    with connect() as con:
        con.execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?) "
            "ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash",
            (username, password_hash, int(time.time())))


def get_user(username):
    with connect() as con:
        return con.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


def get_user_by_id(user_id):
    with connect() as con:
        return con.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def count_users():
    with connect() as con:
        return con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
