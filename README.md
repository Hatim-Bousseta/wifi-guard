# Wi-Fi Guard: a fun DIY Wi-Fi intruder alarm

A Raspberry Pi Zero W scans the local network every 30 seconds. When it finds a
device you haven't approved, an Arduino turns on a red LED and beeps for 3 seconds,
and the device shows up on a small web dashboard.

We built it as a school project, in a team of three.

![Dashboard with two unknown devices](docs/images/dashboard-alert.png)

## How it works

1. `monitor.py` runs on the Pi and sends an ARP request to every address on the network.
2. Each device that answers is saved in SQLite with its MAC and IP address.
3. If the MAC address isn't on the trusted list, an alert is created and the Pi
   sends `ALERT` to the Arduino over USB.
4. On the dashboard you trust the device or dismiss the alert.

It only warns you. To kick someone off, change the Wi-Fi password on your router.

## Parts

- Raspberry Pi Zero W with a microSD card
- Arduino Uno and its USB cable
- Micro-USB OTG adapter (the Zero W has no full-size USB port)
- Breadboard and jumper wires
- 1 green LED, 1 red LED, two 220 Ω resistors
- 1 passive buzzer

## Wiring

![Wiring diagram](docs/images/wiring.svg)

| Arduino pin | Goes to |
|---|---|
| 8 | 220 Ω resistor, then green LED |
| 9 | 220 Ω resistor, then red LED |
| 10 | Buzzer + |
| GND | Short leg of both LEDs, buzzer − |

<img src="docs/images/breadboard.png" width="420" alt="Illustration of the breadboard and the Arduino Uno">

*Illustration of the build. Follow the table for the exact pins.*

## Try the dashboard without any hardware

You need Python 3 on your computer.

```
pip install -r requirements.txt
python manage.py create-user
python manage.py demo
python app.py --http --demo
```

Open http://localhost:8443. The demo uses made-up devices, and a visitor comes and
goes so you can see the alerts. On Windows, `start.bat` runs all of this for you.

## Install on the Raspberry Pi

Upload `arduino/alarm/alarm.ino` with the Arduino IDE. To test it, open the serial
monitor at 9600 baud with "New Line" selected and type `ALERT`.

Connect the Pi to a 2.4 GHz network (the Zero W doesn't support 5 GHz), copy this
folder to it, then run:

```
sudo apt install python3-flask python3-cryptography python3-scapy python3-serial
python3 manage.py create-user
python3 app.py
```

In a second terminal, in the same folder:

```
sudo python3 monitor.py
```

Open `https://<address of the Pi>:8443` and trust your router and your own devices.
The browser warns about the certificate because it is self-signed.

Don't reuse a demo database on the Pi. If you tried the demo there, delete
`data/wifi_guard.db` first. This also deletes the logins.

## Dashboard

| No alert | Device list, history and settings |
|---|---|
| ![Dashboard without alerts](docs/images/dashboard-normal.png) | ![Device list](docs/images/devices.png) |

- **Trust** approves a device. It won't raise alerts anymore.
- **Dismiss** closes the alert, but the device stays unknown and raises a new one
  the next time it connects.
- **Silence buzzer** and **Test alarm** only change the alarm state on the page for now.
  `monitor.py` doesn't pass them on to the Arduino.

You can also change the scan interval, from 10 seconds to 1 hour.

## Serial commands

One command per line, at 9600 baud.

| Command | Effect | Reply |
|---|---|---|
| `OK` | Green LED on, red LED and buzzer off | `ACK:OK` |
| `ALERT` | Red LED on, beeps for 3 seconds | `ACK:ALERT` |
| `STOP` | Buzzer off, LEDs unchanged | `ACK:STOP` |
| `PING` | None, checks the connection | `PONG` |

## Security

- Passwords are hashed with scrypt, and there is no default account.
- The dashboard uses HTTPS. The `--http` option only accepts connections from the same computer.
- Every change needs a login and a CSRF token.
- Five wrong passwords block that address for 60 seconds.

The `data/` folder holds the database, the certificate and the secret key.
Git ignores it. Don't share it.

## Known limits

- A MAC address can be copied, so a skilled attacker could pass as a trusted device.
- Some phones change their MAC address and come back as a new device.
- A device that connects and leaves between two scans can be missed.
- Flask's built-in server is fine at home. Don't open it to the internet.

Only scan networks you own or have permission to scan.

## Files

| File | Role |
|---|---|
| `monitor.py` | Network scan and Arduino commands |
| `arduino/alarm/alarm.ino` | LEDs and buzzer |
| `app.py` | Web server and JSON API |
| `db.py` | Database tables and queries |
| `manage.py` | Logins and demo data |
| `make_cert.py` | HTTPS certificate |
| `static/`, `templates/` | Web pages |
| `tests/` | Tests for the server and the database |

Run the tests with `python -m unittest discover tests`.
