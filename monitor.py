import glob
import ipaddress
import json
import subprocess
import termios
import time
from concurrent.futures import ThreadPoolExecutor

import serial
from scapy.all import ARP, Ether, srp

import db

IFACE = "wlan0"                 # network interface to scan
MAX_MISSED_SCANS = 3            # a sleeping phone can miss a scan

arduino = None         # serial port, opened on first use
sent_state = None      # last state confirmed by the Arduino
active_unknowns = {}   # {mac: number of missed scans}

db.init_db()


def get_network():
    """Return the Pi's own IP and the subnet of the interface."""
    output = subprocess.check_output(
        ["ip", "-j", "-4", "addr", "show", "dev", IFACE], text=True
    )
    info = json.loads(output)[0]["addr_info"][0]
    interface = ipaddress.ip_interface(f"{info['local']}/{info['prefixlen']}")
    return str(interface.ip), interface.network


def arp_scan(network):
    """Send an ARP request to every address and return {ip: mac}."""
    packet = Ether(dst="ff:ff:ff:ff:ff:ff") / ARP(pdst=str(network))
    answered, _ = srp(packet, iface=IFACE, timeout=2, retry=2, verbose=False)
    return {reply.psrc: reply.hwsrc for _, reply in answered}


def ping(ip):
    result = subprocess.run(
        ["ping", "-I", IFACE, "-c", "1", "-W", "1", ip],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return ip, result.returncode == 0


def find_arduino_port():
    """The port name can change after replugging."""
    ports = sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))
    if not ports:
        raise OSError("Arduino not found, check the USB cable")
    return ports[0]


def ask_arduino(command, expected):
    """Send one command and check the Arduino's answer."""
    arduino.reset_input_buffer()
    arduino.write((command + "\n").encode())
    answer = arduino.readline().decode(errors="replace").strip()
    if answer != expected:
        raise OSError(f"unexpected answer to {command}: {answer!r}")


def set_alarm(state, force=False):
    """Send "ALERT" or "OK" if needed. An Arduino failure never stops the scan."""
    global arduino, sent_state
    for _ in range(2):  # second try after a reconnection
        try:
            if arduino is None:
                sent_state = None
                arduino = serial.Serial(
                    find_arduino_port(), 9600, timeout=1, write_timeout=1
                )
                time.sleep(2)  # the Arduino restarts when the port opens
            ask_arduino("PING", "PONG")
            if force or state != sent_state:
                ask_arduino(state, "ACK:" + state)
                sent_state = state
                print("[ARDUINO]", state)
            return
        except (OSError, termios.error) as error:
            print("[ARDUINO] Error:", error)
            sent_state = None
            if arduino is not None:
                arduino.close()
                arduino = None


def update_alarm(unknown, trusted):
    """ALERT once per new unknown device, OK when none is left."""
    new_devices = unknown - set(active_unknowns)

    for mac in list(active_unknowns):
        if mac in trusted:
            del active_unknowns[mac]
        elif mac not in unknown:
            active_unknowns[mac] += 1
            if active_unknowns[mac] >= MAX_MISSED_SCANS:
                del active_unknowns[mac]

    for mac in unknown:
        active_unknowns[mac] = 0

    set_alarm("ALERT" if active_unknowns else "OK", force=bool(new_devices))


def monitor():
    trusted = db.get_trusted_macs()
    my_ip, network = get_network()

    if network.num_addresses > 1024:
        raise ValueError(f"Network {network} is too large to scan")

    targets = [str(ip) for ip in network.hosts() if str(ip) != my_ip]

    with ThreadPoolExecutor(max_workers=50) as pool:
        ping_results = dict(pool.map(ping, targets))

    devices = arp_scan(network)
    unknown = set()

    for ip, mac in sorted(devices.items(), key=lambda d: ipaddress.ip_address(d[0])):
        mac = db.normalize_mac(mac)
        db.save_device(mac, ip)
        status = "ping OK" if ping_results.get(ip) else "no ping reply"

        if mac in trusted:
            print("[TRUSTED]", ip, mac, status)
        else:
            unknown.add(mac)
            db.create_alert(mac, ip)
            print("[UNKNOWN]", ip, mac, status)

    update_alarm(unknown, trusted)
    db.finish_scan()


while True:
    start = time.time()
    try:
        monitor()
    except Exception as error:
        print("Error:", error)

    elapsed = time.time() - start
    print(f"Scan took {elapsed:.1f} s")

    try:
        interval = db.get_settings()["scan_interval"]
    except Exception as error:
        print("Error:", error)
        interval = 30

    time.sleep(max(0, interval - elapsed))
