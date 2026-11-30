"""Runner-only test of Lume's native window source. Only generated windows can be selected."""
import base64
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time
import uuid

work = Path(sys.argv[1])
helper_path = sys.argv[2]
session = str(uuid.uuid4())
children = []


def fixture(name):
    child = subprocess.Popen([work / "fixture-window", name, work])
    children.append(child)
    return child


def wait_for(description, action):
    limit = time.monotonic() + 12
    while time.monotonic() < limit:
        result = action()
        if result:
            return result
        time.sleep(0.2)
    raise RuntimeError(description)


def focus(name):
    (work / (name + ".active")).touch()
    state = work / (name + ".state")
    wait_for("Window did not gain focus: " + name,
             lambda: state.exists() and state.read_text() == "active")


def call(command, **args):
    helper.stdin.write(json.dumps({"command": command, **args}) + "\n")
    helper.stdin.flush()
    if not select.select([helper.stdout], [], [], 8)[0]:
        raise RuntimeError("Timed out reading " + command)
    response = json.loads(helper.stdout.readline())
    if "Err" in response:
        raise RuntimeError(command + ": " + response["Err"])
    return response["Ok"]


def render_frame(colour="red"):
    result = call("share_frame", session=session)
    if not result:
        return False
    fixture_frame = work / "selected-frame.jpg"
    fixture_frame.write_bytes(base64.b64decode(result, validate=True))
    subprocess.run([work / "verify-colour", fixture_frame, colour], check=True)
    return True


try:
    selected = fixture("selected")
    picker = fixture("picker")
    helper = subprocess.Popen([helper_path, str(picker.pid)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True)
    children.append(helper)
    focus("picker")
    selected_id = wait_for("The named synthetic window was not in the real window list",
                           lambda: next((w["id"] for w in call("share_windows")
                                         if w["title"] == "LUME QA selected"), None))
    call("begin_share", session=session, windowId=selected_id,
         focused=(work / "picker.state").read_text() == "active")
    wait_for("Share must start paused while the picker remains in front",
             lambda: call("share_frame", session=session) == "")
    print("Initial frame while the picker is in front: privacy pause.", flush=True)
    focus("selected")
    wait_for("Missing initial red pixels", render_frame)
    focus("picker")
    wait_for("A background window did not enter its privacy pause",
             lambda: call("share_frame", session=session) == "")
    focus("selected")
    wait_for("Missing red pixels after focus returned", render_frame)
    (work / "selected.sibling").touch()
    wait_for("Sibling window did not gain focus",
             lambda: (work / "selected.state").read_text() == "sibling")
    wait_for("Another window of the same application did not trigger the privacy pause",
             lambda: call("share_frame", session=session) == "")
    focus("selected")
    wait_for("Missing red pixels when switching back from a sibling window", render_frame)
    def os_identity():
        return subprocess.check_output([work / "fixture-window", "exists", str(selected_id),
                                         str(selected.pid)],text=True).strip()
    print("Selected identity before minimisation:", os_identity(), flush=True)
    (work / "selected.minimise").touch()
    wait_for("Synthetic selected window did not minimise",
             lambda: (work / "selected.state").read_text() == "minimised")
    wait_for("Minimised selected window still offered in picker",
             lambda: all(w["id"] != selected_id for w in call("share_windows")))
    offscreen_identity = os_identity()
    print("Selected identity during minimisation:", offscreen_identity, flush=True)
    def missing_frame():
        try:
            result = call("share_frame", session=session)
        except RuntimeError as error:
            if "Window closed" not in str(error):
                raise
            return "Window closed"
        if result == "":
            return "privacy marker"
        raise AssertionError("Minimised target produced pixels")
    results=set()
    start=time.monotonic()
    while time.monotonic() - start < 14:
        result = missing_frame()
        assert result == "privacy marker", "Native returned " + result + " instead of a pause"
        results.add(result)
        time.sleep(.3)
    print("Native share_frame for 14 s while minimised:", sorted(results), flush=True)
    focus("selected")
    wait_for("The original window did not return with the same ID",
             lambda: any(w["id"] == selected_id for w in call("share_windows")))
    wait_for("Original native grant did not recover the original red window after minimisation", render_frame)
    print("Native session still has the same window and original pixels after 14 s. The renderer deadline is 12 s.", flush=True)
    existing_session = session
    displays = call("share_displays")
    assert displays, "A real active display must be available"
    print("Active CI monitors:", len(displays), flush=True)
    target_display = displays[0]["id"]
    assert isinstance(displays[0]["title"], str) and len(displays[0]["title"].strip()) > 0
    def refused(command, expected, **args):
        try:
            call(command, **args)
        except RuntimeError as error:
            assert expected in str(error), str(error)
            return
        raise AssertionError(command + " unexpectedly succeeded")
    unknown_display = next(i for i in range(4294967295,4294967000,-1)
                           if i not in {d["id"] for d in displays})
    refused("begin_display_share", "Selected display disconnected", session=existing_session,
            displayId=unknown_display, focused=True)
    refused("begin_display_share", "Local selection required", session=existing_session,
            displayId=target_display, focused=False)
    focus("picker")
    wait_for("Refused display selection changed window consent",
             lambda: call("share_frame", session=existing_session) == "")
    session = str(uuid.uuid4())
    call("begin_display_share", session=session, displayId=target_display, focused=True)
    refused("share_frame", "Session ended", session=existing_session)
    permission = str(uuid.uuid4())
    refused("grant_control", "Display sharing is view only",
            session=session, id=permission, focused=True)
    refused("manual_input", "Permission ended", session=session, id=permission,
            focused=False, event={"kind":"move","x":.5,"y":.5})
    wait_for("Monitor did not show blue frontmost window", lambda: render_frame("blue"))
    focus("selected")
    wait_for("Monitor did not follow the user to the red window", render_frame)
    focus("picker")
    wait_for("Monitor did not follow the user back to the blue window", lambda: render_frame("blue"))
    call("end_share", session=session)
    refused("share_frame", "Session ended", session=session)
    print("Whole-display grant: blue, red, blue across applications, foreign session and unknown display refused, input refused and local stop effective.",flush=True)
    session = str(uuid.uuid4())
    call("begin_share", session=session, windowId=selected_id, focused=True)
    selected.terminate()
    selected.wait(timeout=5)
    wait_for("Closed fixture window still has an identity", lambda: os_identity() == "unlisted")
    refused("share_frame", "Session ended", session=session)
    print("Closing the real selected window invalidated its native session.", flush=True)
    call("end_share", session=session)
    try:
        call("share_frame", session=session)
    except RuntimeError as error:
        if "Session ended" not in str(error):
            raise
    else:
        raise RuntimeError("Ended session still has access to a window")
    message = "Native macOS window source: selected synthetic red content, privacy pause, recovery and local stop passed."
    print(message)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as report:
        print(message, file=report)
finally:
    for child in reversed(children):
        child.terminate()
        child.wait(timeout=5)
