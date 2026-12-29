"""Flask web dashboard for the Wi-Fi intruder detector.

    python manage.py create-user    # once
    python app.py                   # https://<address of the Pi>:8443
"""
import argparse
import os
import secrets
import time
from functools import wraps
from pathlib import Path

from flask import (Flask, abort, flash, g, jsonify, redirect, render_template,
                   request, session, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

import db

MAX_FAILURES = 5        # wrong passwords allowed per address...
LOCKOUT_SECONDS = 60    # ...before it has to wait this long


def load_secret_key():
    """The key that signs session cookies: random, created once, never in the code."""
    path = Path(db.DB_PATH).parent / "secret.key"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_hex(32))
        os.chmod(path, 0o600)
    return path.read_text().strip()


def create_app(https=True):
    db.init_db()
    app = Flask(__name__)
    app.config.update(
        SECRET_KEY=load_secret_key(),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
        SESSION_COOKIE_SECURE=https,
        MAX_CONTENT_LENGTH=16 * 1024,
    )
    failures = {}  # address -> (number of failures, time of the last one)
    # Checked when the username does not exist, so both cases take the same time.
    dummy_hash = generate_password_hash(secrets.token_hex(16))

    # ---------------------------------------------------------- security

    @app.before_request
    def load_user_and_check_csrf():
        g.user = db.get_user_by_id(session["user_id"]) if "user_id" in session else None
        if "csrf" not in session:
            session["csrf"] = secrets.token_hex(32)
        if request.method == "POST":
            sent = request.headers.get("X-CSRF-Token") or request.form.get("csrf", "")
            if not secrets.compare_digest(sent.encode(), session["csrf"].encode()):
                if request.path.startswith("/api/"):
                    return jsonify(error="Your session has expired. Reload the page."), 400
                flash("The page had expired. Please try again.")
                return redirect(url_for("login"))

    @app.after_request
    def security_headers(response):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; "
            "base-uri 'none'; form-action 'self'")
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.endpoint != "static":
            response.headers["Cache-Control"] = "no-store"
        return response

    def login_required(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            if g.user is None:
                if request.path.startswith("/api/"):
                    return jsonify(error="Please log in again."), 401
                return redirect(url_for("login"))
            return view(*args, **kwargs)
        return wrapped

    def lockout_left(address):
        count, last = failures.get(address, (0, 0))
        left = LOCKOUT_SECONDS - (time.time() - last)
        if left <= 0:
            failures.pop(address, None)
            return 0
        return int(left) + 1 if count >= MAX_FAILURES else 0

    # ------------------------------------------------------------- pages

    @app.route("/login", methods=["GET", "POST"])
    def login():
        if request.method == "GET":
            if g.user:
                return redirect(url_for("dashboard"))
            return render_template("login.html", no_users=db.count_users() == 0)

        address = request.remote_addr
        username = request.form.get("username", "").strip()
        error, status = None, 200
        wait = lockout_left(address)
        if wait:
            error, status = f"Too many attempts. Try again in {wait} seconds.", 429
        else:
            user = db.get_user(username)
            valid = check_password_hash(user["password_hash"] if user else dummy_hash,
                                        request.form.get("password", ""))
            if user and valid:
                failures.pop(address, None)
                session.clear()
                session["user_id"] = user["id"]
                session["csrf"] = secrets.token_hex(32)
                return redirect(url_for("dashboard"))
            failures[address] = (failures.get(address, (0, 0))[0] + 1, time.time())
            error, status = "Wrong username or password.", 401
        return render_template("login.html", error=error, username=username,
                               no_users=db.count_users() == 0), status

    @app.post("/logout")
    def logout():
        session.clear()
        return redirect(url_for("login"))

    @app.get("/")
    @login_required
    def dashboard():
        return render_template("dashboard.html",
                               min_interval=db.MIN_SCAN_INTERVAL,
                               max_interval=db.MAX_SCAN_INTERVAL)

    # --------------------------------------------------------------- API

    def overview():
        settings = db.get_settings()
        devices = db.list_devices()
        now = int(time.time())
        return jsonify(
            now=now,
            devices=devices,
            alerts=db.list_alerts(),
            alerts_per_day=db.alerts_per_day(),
            alarm=db.get_alarm_state(),
            stats={
                "online": sum(d["online"] for d in devices),
                "trusted": sum(d["trusted"] for d in devices),
                "unknown": sum(not d["trusted"] for d in devices),
            },
            settings={
                "scan_interval": settings["scan_interval"],
                "buzzer_enabled": bool(settings["buzzer_enabled"]),
            },
            monitor={
                "last_scan": settings["last_scan"],
                "running": now - settings["last_scan"] <= db.offline_after(settings),
            },
        )

    def json_body():
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            abort(400, "Expected a JSON object.")
        return body

    @app.get("/api/overview")
    @login_required
    def api_overview():
        return overview()

    @app.post("/api/devices/<mac>/trust")
    @login_required
    def api_trust(mac):
        name = json_body().get("name", "")
        if not isinstance(name, str) or len(name.strip()) > 40:
            abort(400, "The name can have at most 40 characters.")
        if not db.trust_device(mac, name.strip()):
            abort(404, "Device not found.")
        return overview()

    @app.post("/api/devices/<mac>/untrust")
    @login_required
    def api_untrust(mac):
        if not db.untrust_device(mac):
            abort(404, "This device is not in the trusted list.")
        return overview()

    @app.post("/api/alerts/<int:alert_id>/dismiss")
    @login_required
    def api_dismiss(alert_id):
        if not db.dismiss_alert(alert_id):
            abort(404, "This alert is already closed.")
        return overview()

    @app.post("/api/alarm/silence")
    @login_required
    def api_silence():
        db.silence_alarm()
        return overview()

    @app.post("/api/alarm/test")
    @login_required
    def api_test():
        db.test_alarm()
        return overview()

    @app.post("/api/settings")
    @login_required
    def api_settings():
        body = json_body()
        interval = body.get("scan_interval")
        buzzer = body.get("buzzer_enabled")
        if type(interval) is not int or not db.MIN_SCAN_INTERVAL <= interval <= db.MAX_SCAN_INTERVAL:
            abort(400, f"The scan interval must be a whole number from {db.MIN_SCAN_INTERVAL} "
                       f"to {db.MAX_SCAN_INTERVAL} seconds.")
        if type(buzzer) is not bool:
            abort(400, "buzzer_enabled must be true or false.")
        db.set_setting("scan_interval", interval)
        db.set_setting("buzzer_enabled", buzzer)
        return overview()

    @app.errorhandler(ValueError)
    def bad_value(error):  # e.g. an invalid MAC address in the URL
        return jsonify(error=str(error)), 400

    @app.errorhandler(400)
    @app.errorhandler(404)
    def api_error(error):
        if request.path.startswith("/api/"):
            return jsonify(error=error.description), error.code
        return error

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Wi-Fi intruder detector dashboard")
    parser.add_argument("--host", default="0.0.0.0", help="address to listen on (default: all)")
    parser.add_argument("--port", type=int, default=8443)
    parser.add_argument("--http", action="store_true",
                        help="no HTTPS, this computer only: for development")
    parser.add_argument("--demo", action="store_true",
                        help="simulate the scanner, to try the page without a Pi")
    args = parser.parse_args()

    if args.demo:
        import threading
        import manage
        db.init_db()
        threading.Thread(target=manage.fake_scan, daemon=True).start()

    if args.http:
        create_app(https=False).run(host="127.0.0.1", port=args.port, threaded=True)
    else:
        from make_cert import ensure_certificate
        create_app().run(host=args.host, port=args.port, threaded=True,
                         ssl_context=ensure_certificate())
