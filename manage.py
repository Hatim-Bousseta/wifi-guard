"""Command-line tools.

    python manage.py create-user     create a login, or change its password
    python manage.py demo            fill an EMPTY database with sample data
    python manage.py fake-scan       act as the scanner, to try the page without a Pi
"""
import argparse
import getpass
import sys
import time

from werkzeug.security import generate_password_hash

import db

DEMO_DEVICES = [  # mac, ip, hostname, name (a name means trusted)
    ("3C:52:82:10:4A:01", "192.168.1.1", "gateway", "Home router"),
    ("B8:27:EB:5D:20:11", "192.168.1.10", "raspberrypi", "Raspberry Pi"),
    ("F0:18:98:7C:33:42", "192.168.1.21", "laptop", "Laptop"),
    ("DA:A1:19:08:6E:53", "192.168.1.34", "", "Phone"),
    ("24:0A:C4:91:B7:64", "192.168.1.57", "ESP_91B764", ""),
]
VISITOR = "7A:44:0B:E2:19:75"


def create_user():
    username = input("Username: ").strip()
    if not username:
        sys.exit("The username cannot be empty.")
    password = getpass.getpass("Password (at least 8 characters): ")
    if len(password) < 8:
        sys.exit("The password is too short.")
    if password != getpass.getpass("Repeat password: "):
        sys.exit("The passwords do not match.")
    db.set_user(username, generate_password_hash(password))
    print(f"Saved user {username!r}.")


def fake_scan_once():
    """The same calls the real scanner makes."""
    trusted = db.get_trusted_macs()
    for mac, ip, hostname, _ in DEMO_DEVICES:
        db.save_device(mac, ip, hostname)
        if mac not in trusted and db.create_alert(mac, ip):
            print("New alert:", mac, ip)
    db.finish_scan()


def demo():
    if db.list_devices():
        sys.exit("The database already contains devices, so nothing was changed.")
    now, day = int(time.time()), 86400
    db.save_device(VISITOR, "192.168.1.80", "android-visitor")
    with db.connect() as con:
        for days_ago in (12, 9, 9, 6, 5, 2, 2, 2, 1):
            t = now - days_ago * day
            con.execute("INSERT INTO alerts (mac, ip, created_at, status, resolved_at) "
                        "VALUES (?, '192.168.1.80', ?, 'dismissed', ?)", (VISITOR, t, t + 240))
        con.execute("UPDATE devices SET first_seen = ?, last_seen = ?, connected_at = ?",
                    (now - 12 * day, now - day, now - day))
    for mac, ip, hostname, name in DEMO_DEVICES:
        db.save_device(mac, ip, hostname)
        if name:
            db.trust_device(mac, name)
    fake_scan_once()
    print("Sample data added.")


def fake_scan():
    """Simulate scans, with a visitor who comes and goes so that alerts happen."""
    print("Simulating scans.")
    scan = 0
    try:
        while True:
            fake_scan_once()
            if scan % 10 in (1, 2, 3):   # then away long enough to count as offline
                db.save_device(VISITOR, "192.168.1.80", "android-visitor")
                if VISITOR not in db.get_trusted_macs():
                    db.create_alert(VISITOR, "192.168.1.80")
            scan += 1
            time.sleep(db.get_settings()["scan_interval"])
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    commands = {"create-user": create_user, "demo": demo, "fake-scan": fake_scan}
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=commands)
    args = parser.parse_args()
    db.init_db()
    commands[args.command]()
