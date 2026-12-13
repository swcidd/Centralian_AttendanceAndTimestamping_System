#!/usr/bin/env python3
"""Watch the ESP32 terminal's scan activity in real time.

Reads the serial port and prints a clean, colorized view of card scans:
detections, auth results, JSON parses, and HTTP status. Repeated I2C
errors are collapsed into a summary line. A live status line at the
bottom shows uptime, cards scanned, last result, and error counts.

Keys:
    C   send CANCEL to the terminal
    W   send WRITE|25-1809-52|Test|User (test write mode)
    Q   quit

Requires pyserial (available in PlatformIO's penv).
"""

import argparse
import queue
import re
import sys
import threading
import time

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    sys.exit("pyserial not found. Run with ~/.platformio/penv/bin/python")

# ANSI colors
RESET = "\033[0m"
DIM = "\033[2m"
RED = "\033[91m"
GREEN = "\033[92m"
YELLOW = "\033[93m"
BLUE = "\033[94m"
MAGENTA = "\033[95m"
CYAN = "\033[96m"

# Patterns
RX_CARD = re.compile(r"Card detected:\s*(\w+)")
RX_AUTH_A = re.compile(r"Auth OK with Key A")
RX_AUTH_B = re.compile(r"Auth OK with Key B")
RX_BLOCKS = re.compile(r"All (\d+) blocks read OK")
RX_RAW = re.compile(r"Card raw \((\d+) bytes\)")
RX_JSON = re.compile(r"Parsed JSON: school_id=(\S+) name=(.+)")
RX_HTTP = re.compile(r"HTTP Status\s*:\s*(\d+)")
RX_MAC = re.compile(r"Device MAC\s*:\s*(\S+)")
RX_SIG = re.compile(r"Signature\s*:\s*(\S+)")
RX_WRITE = re.compile(r"\[nfcWriteData\] Tap a card to write")
RX_WRITTEN = re.compile(r"Card written successfully")
RX_WRITE_FAIL = re.compile(r"Card write failed")
RX_VERIFY_OK = re.compile(r"VERIFY OK")
RX_VERIFY_FAIL = re.compile(r"VERIFY FAIL")
RX_LISTEN = re.compile(r"Encoder server listening on (\S+)")
RX_I2C = re.compile(r"i2cRead returned Error (\d+)")
RX_CANCELLED = re.compile(r"Write mode cancelled")
RX_WIFI = re.compile(r"WiFi connected")
RX_PN532_NOT_FOUND = re.compile(r"PN532 not found")

ANSI_ESCAPE = re.compile(r"\x1b\[[0-9;]*m")


def strip_ansi(text: str) -> str:
    return ANSI_ESCAPE.sub("", text)


def http_color(code: int) -> str:
    if 200 <= code < 300:
        return GREEN
    if 300 <= code < 500:
        return YELLOW
    return RED


def format_uptime(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}"


class ScanMonitor:
    def __init__(
        self,
        port: str | None,
        baud: int,
        use_color: bool,
        show_status: bool,
        collapse_i2c: bool,
        health_url: str | None,
    ):
        self.port = port
        self.baud = baud
        self.use_color = use_color
        self.show_status = show_status
        self.collapse_i2c = collapse_i2c
        self.health_url = health_url

        self.ser = serial.Serial(timeout=0)
        self.running = True
        self.kb_queue: queue.Queue = queue.Queue()

        self.start_time = time.time()
        self.cards_scanned = 0
        self.last_event = "—"
        self.last_event_time: float | None = None
        self.i2c_error_count = 0
        self.pending_i2c = 0
        self.total_i2c = 0
        self.health_status = "—"
        self.health_latency: float | None = None

        self.buf = ""

        # Keyboard thread (Unix only)
        if sys.platform != "win32":
            self.kb_thread = threading.Thread(target=self._keyboard_loop, daemon=True)
            self.kb_thread.start()

        # Health polling thread
        if self.health_url:
            self.health_thread = threading.Thread(
                target=self._health_loop, daemon=True
            )
            self.health_thread.start()

    def c(self, text: str, color: str = "") -> str:
        if not self.use_color:
            return text
        return f"{color}{text}{RESET}"

    def _keyboard_loop(self):
        """Read single chars from stdin in raw mode (Unix only)."""
        import termios
        import tty

        fd = sys.stdin.fileno()
        old = termios.tcgetattr(fd)
        try:
            tty.setraw(fd)
            while self.running:
                ch = sys.stdin.read(1)
                if ch == "\x03":  # Ctrl+C
                    self.kb_queue.put(None)
                    break
                self.kb_queue.put(ch)
        finally:
            termios.tcsetattr(fd, termios.TCSADRAIN, old)

    def _health_loop(self):
        import urllib.request

        while self.running:
            try:
                t0 = time.time()
                req = urllib.request.Request(
                    self.health_url, headers={"User-Agent": "scan_monitor"}
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    body = resp.read()
                latency = (time.time() - t0) * 1000
                ok = b'"ok":true' in body
                self.health_status = "online" if ok else "degraded"
                self.health_latency = latency
            except Exception:
                self.health_status = "offline"
                self.health_latency = None
            # Sleep in small increments so shutdown is responsive
            for _ in range(50):
                if not self.running:
                    return
                time.sleep(0.1)

    def detect_port(self) -> str | None:
        """Auto-detect the ESP32 serial port."""
        candidates = []
        for info in list_ports.comports():
            # Espressif VID:PID pairs
            if info.vid in (0x303A, 0x30A2) or info.description in (
                "USB Serial",
                "USB-UART",
                "CP210x",
                "UART Bridge",
            ):
                candidates.append(info.device)
            elif info.device.startswith("/dev/ttyACM") or info.device.startswith(
                "/dev/ttyUSB"
            ):
                candidates.append(info.device)

        if not candidates:
            return None
        return candidates[0]

    def connect(self) -> bool:
        if not self.port:
            detected = self.detect_port()
            if detected:
                print(f"[monitor] auto-detected port: {detected}")
                self.port = detected
            else:
                print(
                    self.c("[monitor] no serial port found", RED),
                    file=sys.stderr,
                )
                return False

        self.ser.port = self.port
        self.ser.baudrate = self.baud
        try:
            self.ser.open()
        except serial.SerialException as exc:
            print(
                self.c(f"[monitor] cannot open {self.port}: {exc}", RED),
                file=sys.stderr,
            )
            return False

        print(self.c(f"[monitor] connected to {self.port} @ {self.baud}", GREEN))
        if self.health_url:
            print(
                self.c(f"[monitor] health polling: {self.health_url}", DIM)
            )
        print(
            self.c(
                "[monitor] keys: [C]ancel  [W]rite test  [Q]uit", DIM
            )
        )
        return True

    def send(self, text: str):
        try:
            self.ser.write(text.encode())
            self.ser.flush()
            print(self.c(f"[send] {text.strip()}", CYAN))
        except serial.SerialException as exc:
            print(self.c(f"[send] failed: {exc}", RED))

    def flush_i2c(self):
        if self.pending_i2c > 0:
            count = self.pending_i2c
            self.pending_i2c = 0
            label = "error" if count == 1 else "errors"
            print(
                self.c(
                    f"[i2c] Error 263 x{count} {label} (collapsed)", DIM
                )
            )

    def process_line(self, line: str):
        line = strip_ansi(line).strip()
        if not line:
            return

        # Collapse repeated I2C errors
        m = RX_I2C.search(line)
        if m:
            self.i2c_error_count += 1
            self.total_i2c += 1
            self.pending_i2c += 1
            return

        # Flush any pending I2C collapse before printing other lines
        self.flush_i2c()

        # Card detected
        m = RX_CARD.search(line)
        if m:
            uid = m.group(1)
            self.cards_scanned += 1
            self.last_event = f"CARD {uid}"
            self.last_event_time = time.time()
            print(self.c(f"[CARD] {uid} — reading...", GREEN))
            return

        if RX_AUTH_A.search(line):
            print(self.c("  [auth] Key A OK", GREEN))
            return
        if RX_AUTH_B.search(line):
            print(self.c("  [auth] Key B OK", GREEN))
            return

        m = RX_BLOCKS.search(line)
        if m:
            print(self.c(f"  [read] {m.group(1)} blocks OK", BLUE))
            return

        m = RX_RAW.search(line)
        if m:
            print(self.c(f"  [raw] {m.group(1)} bytes", DIM))
            return

        m = RX_JSON.search(line)
        if m:
            school_id, name = m.group(1), m.group(2)
            self.last_event = f"JSON {name}"
            self.last_event_time = time.time()
            print(
                self.c(f"  [json] {name} · {school_id}", GREEN)
            )
            return

        m = RX_HTTP.search(line)
        if m:
            code = int(m.group(1))
            color = http_color(code)
            self.last_event = f"HTTP {code}"
            self.last_event_time = time.time()
            print(self.c(f"  [post] HTTP {code}", color))
            return

        m = RX_MAC.search(line)
        if m:
            print(self.c(f"  [mac] {m.group(1)}", DIM))
            return

        m = RX_SIG.search(line)
        if m:
            print(self.c(f"  [sig] {m.group(1)}...", DIM))
            return

        if RX_WRITE.search(line):
            self.last_event = "WRITE MODE"
            self.last_event_time = time.time()
            print(self.c("[WRITE] tap a card to write...", YELLOW))
            return

        if RX_WRITTEN.search(line):
            self.last_event = "WRITTEN"
            self.last_event_time = time.time()
            print(self.c("[WRITTEN] card written successfully", GREEN))
            return

        if RX_WRITE_FAIL.search(line):
            self.last_event = "WRITE FAILED"
            self.last_event_time = time.time()
            print(self.c("[WRITE FAIL] card write failed", RED))
            return

        if RX_VERIFY_OK.search(line):
            print(self.c("[VERIFY] OK", GREEN))
            return
        if RX_VERIFY_FAIL.search(line):
            print(self.c("[VERIFY] FAILED", RED))
            return

        m = RX_LISTEN.search(line)
        if m:
            print(self.c(f"[encoder] listening on {m.group(1)}", MAGENTA))
            return

        if RX_CANCELLED.search(line):
            print(self.c("[cancelled] write mode cancelled", DIM))
            return

        if RX_WIFI.search(line):
            print(self.c("[wifi] connected", GREEN))
            return

        if RX_PN532_NOT_FOUND.search(line):
            print(self.c("[pn532] not found", RED))
            return

        # Framework / unknown lines: dim
        if line.startswith("[") or line.startswith("E (") or line.startswith("W ("):
            print(self.c(line, DIM))

    def draw_status(self):
        if not self.show_status:
            return
        elapsed = time.time() - self.start_time
        parts = [
            self.c("scan_monitor", CYAN),
            self.c(f"up {format_uptime(elapsed)}", DIM),
            self.c(f"cards {self.cards_scanned}", GREEN),
            self.c(f"last {self.last_event}", DIM),
        ]
        if self.total_i2c > 0:
            parts.append(self.c(f"i2c-err {self.total_i2c}", YELLOW))
        if self.health_url:
            if self.health_status == "online" and self.health_latency:
                parts.append(
                    self.c(
                        f"reader online {self.health_latency:.0f}ms", GREEN
                    )
                )
            elif self.health_status == "offline":
                parts.append(self.c("reader offline", RED))
            else:
                parts.append(self.c(f"reader {self.health_status}", DIM))
        parts.append(self.c("[C]ancel [W]rite [Q]uit", DIM))

        status = " │ ".join(parts)
        # Save cursor, write status on the last line, restore cursor
        sys.stdout.write("\0337")  # save cursor (DECSC)
        sys.stdout.write("\r" + "\033[K")  # clear line
        sys.stdout.write(status)
        sys.stdout.write("\0338")  # restore cursor (DECRC)
        sys.stdout.flush()

    def handle_key(self, ch: str):
        if ch is None or ch in ("q", "Q"):
            self.running = False
        elif ch in ("c", "C"):
            self.send("CANCEL\n")
        elif ch in ("w", "W"):
            self.send("WRITE|25-1809-52|Test|User\n")

    def run(self):
        last_status = time.time()
        try:
            while self.running:
                # Drain keyboard
                if sys.platform != "win32":
                    try:
                        while True:
                            ch = self.kb_queue.get_nowait()
                            self.handle_key(ch)
                            if not self.running:
                                break
                    except queue.Empty:
                        pass

                # Read serial (non-blocking)
                data = self.ser.read(4096)
                if data:
                    self.buf += data.decode("utf-8", errors="replace")
                    while "\n" in self.buf:
                        line, self.buf = self.buf.split("\n", 1)
                        self.process_line(line)

                # Status refresh every 0.5s
                now = time.time()
                if now - last_status >= 0.5:
                    self.draw_status()
                    last_status = now

                time.sleep(0.02)
        except KeyboardInterrupt:
            pass
        finally:
            self.running = False
            # Restore terminal cooked mode promptly
            sys.stdout.write("\033[K\r")
            sys.stdout.flush()
            self.ser.close()
            elapsed = time.time() - self.start_time
            print(
                self.c(
                    f"\n[monitor] stopped — up {format_uptime(elapsed)}, "
                    f"cards {self.cards_scanned}, i2c-errors {self.total_i2c}",
                    DIM,
                )
            )


def main():
    parser = argparse.ArgumentParser(
        description="Watch ESP32 terminal scan activity in real time."
    )
    parser.add_argument(
        "--port",
        default=None,
        help="Serial port (auto-detect if omitted)",
    )
    parser.add_argument(
        "--baud",
        type=int,
        default=115200,
        help="Baud rate (default 115200)",
    )
    parser.add_argument(
        "--no-color",
        action="store_true",
        help="Disable ANSI colors",
    )
    parser.add_argument(
        "--no-status",
        action="store_true",
        help="Hide the live status line",
    )
    parser.add_argument(
        "--filter-i2c",
        action="store_true",
        help="Filter out I2C errors entirely (default: collapse them)",
    )
    parser.add_argument(
        "--health",
        default=None,
        metavar="URL",
        help="Poll this URL every 5s (e.g. http://192.168.0.105:8787/health)",
    )
    args = parser.parse_args()

    monitor = ScanMonitor(
        port=args.port,
        baud=args.baud,
        use_color=not args.no_color,
        show_status=not args.no_status,
        collapse_i2c=not args.filter_i2c,
        health_url=args.health,
    )
    if not monitor.connect():
        sys.exit(1)
    monitor.run()


if __name__ == "__main__":
    main()
