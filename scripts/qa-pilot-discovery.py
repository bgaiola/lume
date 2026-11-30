"""Exercise the real Mac keychain and Xcode launch with no identity or Apple login."""
import os
import pty
import select
import signal
import subprocess
import sys
import time

def check(script, expects_setup):
    check_only = subprocess.run(["/bin/bash", script, "--check"], capture_output=True, timeout=10)
    assert check_only.returncode == 1 and b"Developer ID Application" in check_only.stdout + check_only.stderr
    parent, child = pty.openpty()
    proc = subprocess.Popen(["/bin/bash", script], stdin=child, stdout=child, stderr=child, start_new_session=True)
    os.close(child)
    output = b""
    try:
        deadline = time.monotonic() + 70
        while time.monotonic() < deadline:
            if select.select([parent], [], [], 0.5)[0]:
                try:
                    data = os.read(parent, 8192)
                except OSError:
                    break
                if not data:
                    break
                output += data
            if b"Manage Certificates" in output and subprocess.run(["/usr/bin/pgrep", "-x", "Xcode"], stdout=subprocess.DEVNULL).returncode == 0:
                time.sleep(4)
                assert proc.poll() is None, "Should continue waiting for a certificate"
                break
            if proc.poll() is not None:
                break
        if expects_setup:
            assert b"Manage Certificates" in output and b"Developer ID Application" in output, output
            assert proc.poll() is None
            subprocess.run(["/usr/bin/pgrep", "-x", "Xcode"], check=True, stdout=subprocess.DEVNULL)
        else:
            assert proc.wait(timeout=4) == 1 and b"Manage Certificates" not in output, output
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=4)
        os.close(parent)

check(sys.argv[1], False)
check(sys.argv[2], True)
print("Old pilot stops on a missing certificate. New pilot opens Xcode and waits. Read-only checks still exit.")
