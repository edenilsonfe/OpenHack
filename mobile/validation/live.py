"""Connect one named disposable emulator to a local OpenHack dashboard.

Run manually on the SDK host. The server never receives a host path or ADB
access. Only one generated package is accepted per invocation. Test output
stays under the operator's output directory, including the screenshots.
"""
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import secrets
import sys
import tempfile
import time

from device import Device, DeviceError, MIB, digest, options, require, verify_inputs


class LiveDevice(Device):
    def __init__(self, args):
        super().__init__(args)
        require(1024 <= args.dashboard_port <= 65535, "Expected a local dashboard port.")
        self.port = args.dashboard_port
        self.secret = secrets.token_hex(32)
        self.job = None
        self.last = 0

    def send(self, action, limit=0, **fields):
        data = {"action": action, **fields}
        if self.job:
            data["job"] = self.job
        # No proxy, redirects, provider token or remote host.
        client = HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            client.request("POST", "/api/mobile/lab", body=json.dumps(data).encode(), headers={
                "Content-Type": "application/json", "X-OpenHack-Client": "dashboard", "X-OpenHack-Lab": self.secret})
            response = client.getresponse()
            require(response.status == 200, "The dashboard session expired or was stopped.")
            bound = limit or 65536
            raw = response.read(bound + 1)
            require(0 < len(raw) <= bound, "Unexpected response size.")
            self.last = time.monotonic()
            return raw if limit else json.loads(raw)
        finally:
            client.close()

    def before_install(self):
        super().before_install()
        self.send("heartbeat")

    def call(self, *args, raw=False):
        if self.job and time.monotonic()-self.last > 3:
            self.send("heartbeat")
        return super().call(*args, raw=raw)

    def step(self, name, identity=None):
        super().step(name, identity)
        self.send("step", check=name)

    def connect(self, args):
        self.verify_device()
        require(not args.output.exists(), "Use a fresh output directory for this session.")
        sdk = int(self.call("shell", "getprop", "ro.build.version.sdk"))
        print("Ready for one local dashboard request on", self.avd, "· API", sdk, flush=True)
        end = time.monotonic() + 900
        while time.monotonic() < end:
            task = self.send("poll", name=self.avd, sdk=sdk)
            if task.get("waiting") is True:
                time.sleep(2)
                continue
            require(re.fullmatch(r"[a-f0-9-]{36}", task["job"]), "Invalid validation request.")
            self.job = task["job"]
            with tempfile.TemporaryDirectory(prefix="openhack-avd-") as work:
                args.project = Path(work)/"data.zip"
                args.apk = Path(work)/"recovered.apk"
                args.project.write_bytes(self.send("project", 6*MIB))
                data = self.send("apk", 24*MIB)
                require(task["apk"] == digest(data), "The supplied test APK changed.")
                args.apk.write_bytes(data)
                report, model = verify_inputs(args.project, args.apk, args.trusted)
                require(report["fingerprint"] == task["fingerprint"], "The selected plan changed.")
                args.flow, args.case, args.expect_text = task["flow"], task["example"], None
                args.additional=task.get("additional",[])
                require(type(args.flow) is list and all(type(n) is int for n in args.flow)
                        and type(args.additional) is list and (args.case or not args.additional)
                        and type(args.case) is list and len(args.case) in (0, 2)
                        and all(type(n) is str and 0 < len(n) <= 128 for n in args.case), "Invalid test examples.")
                self.run(report, model, args)
                self.send("finish", report=self.log)
                self.job = None
                return
        raise DeviceError("Session timed out before a test started.")


def main():
    args = options(live=True)
    client = LiveDevice(args)
    try:
        client.connect(args)
    finally:
        if client.job:
            try:
                client.send("failed")
            except Exception:
                pass


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(str(exc) if isinstance(exc, DeviceError) else "Check the local dashboard, disposable AVD and trusted runtime.",
              file=sys.stderr)
        sys.exit(1)
