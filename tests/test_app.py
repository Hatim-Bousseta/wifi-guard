"""Run from the project folder with:  python -m unittest discover tests"""
import re
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from werkzeug.security import generate_password_hash

import app as web
import db

MAC = "AA:BB:CC:DD:EE:01"
PASSWORD = "test-only-password"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        db.DB_PATH = Path(self.tmp.name) / "test.db"
        self.client = web.create_app(https=False).test_client()
        db.set_user("admin", generate_password_hash(PASSWORD))

    def set_time(self, mac, seconds_ago):
        """Pretend a device was last seen some time ago."""
        t = int(time.time()) - seconds_ago
        with db.connect() as con:
            con.execute("UPDATE devices SET last_seen = ?, connected_at = ? WHERE mac = ?", (t, t, mac))
            con.execute("UPDATE alerts SET created_at = ? WHERE mac = ?", (t, mac))

    def login(self, password=PASSWORD, username="admin"):
        page = self.client.get("/login").get_data(as_text=True)
        csrf = re.search(r'name="csrf" value="(\w+)"', page).group(1)
        return self.client.post("/login", data={"username": username, "password": password, "csrf": csrf})

    def post(self, path, body=None):
        page = self.client.get("/").get_data(as_text=True)
        csrf = re.search(r'name="csrf" content="(\w+)"', page).group(1)
        return self.client.post(path, json=body or {}, headers={"X-CSRF-Token": csrf})


class DatabaseTest(Base):
    def test_one_alert_per_connection(self):
        db.save_device("aa-bb-cc-dd-ee-01", "192.168.1.5")
        self.assertIsNotNone(db.create_alert(MAC))
        db.save_device(MAC)
        self.assertIsNone(db.create_alert(MAC))
        db.dismiss_alert(db.list_alerts()[0]["id"])
        db.save_device(MAC)
        self.assertIsNone(db.create_alert(MAC), "still connected: no new alert")
        self.set_time(MAC, 600)
        db.save_device(MAC)
        self.assertIsNotNone(db.create_alert(MAC), "reconnected: new alert")

    def test_trusted_device_never_alerts(self):
        db.save_device(MAC)
        db.create_alert(MAC)
        db.trust_device(MAC, "Phone")
        self.assertEqual(db.list_alerts()[0]["status"], "trusted")
        self.assertIn(MAC, db.get_trusted_macs())
        self.assertIsNone(db.create_alert(MAC))
        db.untrust_device(MAC)
        self.assertIsNotNone(db.create_alert(MAC), "trust removed: alert again")

    def test_alarm_state(self):
        self.assertEqual(db.get_alarm_state(), {"red": False, "green": True, "buzzer": False})
        db.save_device(MAC)
        db.create_alert(MAC)
        self.assertEqual(db.get_alarm_state(), {"red": True, "green": False, "buzzer": True})
        db.silence_alarm()
        self.assertEqual(db.get_alarm_state(), {"red": True, "green": False, "buzzer": False})
        db.save_device("AA:BB:CC:DD:EE:02")
        db.create_alert("AA:BB:CC:DD:EE:02")
        self.assertTrue(db.get_alarm_state()["buzzer"], "a second intruder sounds again")
        db.set_setting("buzzer_enabled", 0)
        self.assertFalse(db.get_alarm_state()["buzzer"])

    def test_alarm_test_is_temporary(self):
        db.test_alarm()
        self.assertTrue(db.get_alarm_state()["buzzer"])
        db.set_setting("test_until", time.time() - 1)
        self.assertFalse(db.get_alarm_state()["red"])

    def test_alerts_per_day(self):
        db.save_device(MAC)
        db.create_alert(MAC)
        days = db.alerts_per_day()
        self.assertEqual(len(days), 14)
        self.assertEqual(days[-1]["count"], 1)
        self.assertEqual(sum(d["count"] for d in days), 1)

    def test_invalid_mac(self):
        with self.assertRaises(ValueError):
            db.save_device("not-a-mac")


class WebTest(Base):
    def test_login_is_required(self):
        self.assertEqual(self.client.get("/").headers["Location"], "/login")
        self.assertEqual(self.client.get("/api/overview").status_code, 401)

    def test_login_and_logout(self):
        self.assertEqual(self.login("wrong").status_code, 401)
        self.assertEqual(self.login(username="nobody").status_code, 401)
        self.assertEqual(self.login().status_code, 302)
        self.assertEqual(self.client.get("/").status_code, 200)
        self.post("/logout")
        self.assertEqual(self.client.get("/api/overview").status_code, 401)

    def test_password_is_hashed(self):
        self.assertNotIn(PASSWORD, db.get_user("admin")["password_hash"])

    def test_lockout_after_five_failures(self):
        for _ in range(5):
            self.login("wrong")
        self.assertEqual(self.login().status_code, 429)

    def test_csrf_token_is_required(self):
        self.login()
        self.assertEqual(self.client.post("/api/alarm/silence", json={}).status_code, 400)

    def test_trust_dismiss_and_silence(self):
        self.login()
        db.save_device(MAC, "192.168.1.5")
        alert = db.create_alert(MAC)
        self.assertFalse(self.post("/api/alarm/silence").json["alarm"]["buzzer"])
        self.assertEqual(self.post(f"/api/alerts/{alert}/dismiss").status_code, 200)
        self.assertEqual(self.post(f"/api/alerts/{alert}/dismiss").status_code, 404)
        answer = self.post(f"/api/devices/{MAC}/trust", {"name": "TV"}).json
        self.assertEqual((answer["devices"][0]["name"], answer["stats"]["trusted"]), ("TV", 1))
        self.assertEqual(self.post(f"/api/devices/{MAC}/untrust").json["stats"]["unknown"], 1)
        self.assertEqual(self.post("/api/devices/bad/trust", {"name": ""}).status_code, 400)

    def test_settings_are_validated(self):
        self.login()
        good = self.post("/api/settings", {"scan_interval": 60, "buzzer_enabled": False})
        self.assertEqual(good.json["settings"], {"scan_interval": 60, "buzzer_enabled": False})
        for interval in (1, 99999, "60", 12.5, True, None):
            bad = self.post("/api/settings", {"scan_interval": interval, "buzzer_enabled": True})
            self.assertEqual(bad.status_code, 400, interval)
        self.assertEqual(db.get_settings()["scan_interval"], 60)

    def test_monitor_status(self):
        self.login()
        self.assertFalse(self.client.get("/api/overview").json["monitor"]["running"])
        db.finish_scan()
        self.assertTrue(self.client.get("/api/overview").json["monitor"]["running"])


if __name__ == "__main__":
    unittest.main()
