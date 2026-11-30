"""QA endpoints only. This override is consumed on the isolated simulator branch."""
import json
import os
import plistlib
from pathlib import Path
assert os.environ.get("GITHUB_REF_NAME") == "qa/macos-0.3.3-loopback"
repo = Path(os.environ["GITHUB_WORKSPACE"])
tauri = repo / "apps/desktop/src-tauri"
cfg = json.loads((tauri / "tauri.conf.json").read_text())
csp = cfg["app"]["security"]["devCsp"].replace("ws://localhost:3001;", "ws://localhost:3001 ws://127.0.0.1:3001 http://127.0.0.1:3000 http://127.0.0.1:3001;")
assert "ipc:" in csp and "lumeapp.es" not in csp
override = {
    "productName": "LumeQA", "identifier": "es.lume.qa.loopback",
    "build": {"beforeBuildCommand": "pnpm -w desktop:web --local"},
    "app": {"security": {"csp": csp}}
}
(Path(os.environ["RUNNER_TEMP"]) / "qa-loopback.json").write_text(json.dumps(override))
info = tauri / "Info.plist"
metadata = plistlib.loads(info.read_bytes())
metadata["NSAppTransportSecurity"]["NSAllowsLocalNetworking"] = True
info.write_bytes(plistlib.dumps(metadata))
