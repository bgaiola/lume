#!/usr/bin/python3
"""Signs the image for macOS that desktop-release leaves without a signature, and takes it to Apple.

For the Mac of whoever has the certificate, with a double click. The image has to be next to this file, with the
SHA256SUMS that came with it, and ends up in the folder "Aprobado por Apple". It can be closed halfway: opened
again, it follows the same request.

    --sin-apple   stops when it is signed
    --con <name>  signs with that certificate, whoever gave it. Apple only approves the ones it gives
"""
import argparse
import fcntl
import hashlib
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILE = os.environ.get("LUME_NOTARY_PROFILE", "LUME")
# The same as apps/desktop/src-tauri/entitlements.plist.
ENTITLEMENTS = {"com.apple.security.device.audio-input": True}


def stop(*lines):
    sys.exit("\n" + "\n".join(lines))


def say(text):
    print(f"\n{text}", flush=True)


def run(*command, **options):
    return subprocess.run([str(part) for part in command], check=True, **options)


def quietly(*command):
    return run(*command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True).stdout


@contextmanager
def opened(image, *options):
    with tempfile.TemporaryDirectory(prefix="lume-") as folder:
        quietly("/usr/bin/hdiutil", "attach", "-nobrowse", *options, "-mountpoint", folder, image)
        try:
            yield Path(folder) / "Lume.app"
        finally:
            quietly("/usr/bin/hdiutil", "detach", "-force", folder)


def the_image():
    """The one that is next to this file, as it was when it was tried."""
    images = sorted(HERE.glob("Lume_*_aarch64.dmg"))
    if len(images) != 1:
        stop("Al lado de este archivo tiene que haber un solo instalador de Mac (Lume_..._aarch64.dmg).")
    digest = hashlib.sha256(images[0].read_bytes()).hexdigest()
    sums = HERE / "SHA256SUMS"
    if not sums.is_file() or f"{digest}  {images[0].name}" not in sums.read_text().splitlines():
        stop("Este instalador no es el que se probó. Vuelve a copiar la carpeta entera y abre este archivo otra vez.")
    return images[0], digest


def the_certificate(wanted):
    """What codesign calls it, and the team it belongs to."""
    found = quietly("/usr/bin/security", "find-identity", "-v", "-p", "codesigning")
    # The same one appears as many times as places have it.
    every = dict.fromkeys(re.findall(r'^\s*\d+\) ([0-9A-F]{40}) "(.+)"$', found, re.M))
    some = [each for each in every if each[1] == wanted or not wanted and each[1].startswith("Developer ID Application:")]
    if not some:
        stop(
            "En este Mac no está el certificado para firmar programas (Developer ID Application).",
            "Para crearlo aquí: Xcode, menú Xcode, Ajustes, Cuentas (Accounts). Entra con la cuenta de Apple que paga",
            "el programa de desarrollo, elige el equipo, pulsa Manage Certificates, el signo + y Developer ID Application.",
            "Después abre este archivo otra vez.",
        )
    if len(some) > 1:
        say("Hay más de un certificado:")
        for number, (_, name) in enumerate(some, 1):
            print(f"  {number}) {name}")
        answer = input("Escribe el número del que hay que usar: ").strip()
        if not answer.isdigit() or not 1 <= int(answer) <= len(some):
            stop("Ese número no está en la lista.")
        some = [some[int(answer) - 1]]
    digest, name = some[0]
    team = re.search(r"\(([A-Z0-9]{10})\)$", name)
    return digest, name, team and team[1]


def sign(source, target, certificate, work):
    """The same image, with the application and the image signed. What it looks like when it is opened stays."""
    editable = work / "editable.dmg"
    entitlements = work / "entitlements.plist"
    entitlements.write_bytes(plistlib.dumps(ENTITLEMENTS))
    quietly("/usr/bin/hdiutil", "convert", source, "-format", "UDRW", "-o", editable)
    with opened(editable) as app:
        quietly(
            "/usr/bin/codesign", "--force", "--sign", certificate, "--timestamp", "--options", "runtime",
            "--entitlements", entitlements, app,
        )
    signed = work / source.name
    quietly("/usr/bin/hdiutil", "convert", editable, "-format", "UDZO", "-imagekey", "zlib-level=9", "-o", signed)
    editable.unlink()
    quietly(
        "/usr/bin/codesign", "--sign", certificate, "--timestamp", "--identifier", "app.lume.desktop.dmg", signed
    )
    signed.replace(target)


def check(image, version, approved):
    quietly("/usr/bin/codesign", "--verify", "--strict", image)
    with opened(image, "-readonly") as app:
        quietly("/usr/bin/codesign", "--verify", "--strict", "--deep", app)
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"]) != ("app.lume.desktop", version):
            stop("Dentro del instalador hay otra cosa. No lo publiques.")
        for each in (app, *app.rglob("*")):
            wanted = 0o755 if each.is_dir() else 0o644
            if each.stat().st_mode & wanted != wanted:
                stop(f"Otras personas del mismo Mac no podrían abrir {each.name}. No lo publiques.")
        if approved:
            quietly("/usr/sbin/spctl", "--assess", "--type", "execute", app)
    if approved:
        quietly("/usr/bin/xcrun", "stapler", "validate", image)
        quietly("/usr/sbin/spctl", "--assess", "--type", "open", "--context", "context:primary-signature", image)


def enter_apple(team):
    """The first time, Apple asks who this is. The Mac remembers it."""
    known = ["/usr/bin/xcrun", "notarytool", "history", "--keychain-profile", PROFILE]
    if subprocess.run(known, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        return
    say("Apple tiene que saber quién envía el instalador. Solo lo pregunta esta vez.")
    print("Se abre account.apple.com: en Inicio de sesión y seguridad, Contraseñas de apps, crea una que se llame Lume.")
    print("Cuando la herramienta de Apple te pida la contraseña, pega esa.")
    run("/usr/bin/open", "https://account.apple.com/")
    account = input("Correo de tu cuenta de Apple: ").strip()
    if not account:
        stop("Falta el correo de la cuenta de Apple.")
    run("/usr/bin/xcrun", "notarytool", "store-credentials", PROFILE, "--apple-id", account, "--team-id", team)


def ask_apple(image, request):
    def notary(*order):
        said = run(
            "/usr/bin/xcrun", "notarytool", *order, "--keychain-profile", PROFILE, "--output-format", "plist",
            stdout=subprocess.PIPE,
        )
        return plistlib.loads(said.stdout)

    if not request.exists():
        sent = str(uuid.UUID(notary("submit", image)["id"]))
        half = request.with_suffix(".half")
        half.write_text(sent)
        half.replace(request)
    number = request.read_text().strip()
    while (status := notary("info", number)["status"]) == "In Progress":
        say("Apple está mirando el instalador. Suele tardar unos minutos. Puedes cerrar esto y volver a abrirlo.")
        waiting = ["/usr/bin/xcrun", "notarytool", "wait", number, "--keychain-profile", PROFILE, "--timeout", "30m"]
        subprocess.run(waiting, stdout=subprocess.DEVNULL)
    if status != "Accepted":
        why = subprocess.run(
            ["/usr/bin/xcrun", "notarytool", "log", number, "--keychain-profile", PROFILE], stdout=subprocess.PIPE, text=True
        )
        request.unlink()
        stop(f"Apple no lo ha aprobado ({status}). Esto es lo que dice:", why.stdout)


def main():
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--sin-apple", action="store_true")
    parser.add_argument("--con")
    options = parser.parse_args()
    if sys.platform != "darwin":
        stop("Abre este archivo en un Mac.")
    # What codesign writes inside the application is for whoever installs it too.
    os.umask(0o022)
    xcode = Path("/Applications/Xcode.app/Contents/Developer")
    if not os.environ.get("DEVELOPER_DIR") and (xcode / "usr/bin/notarytool").is_file():
        os.environ["DEVELOPER_DIR"] = str(xcode)

    source, digest = the_image()
    version = source.name.split("_")[1]
    certificate, name, team = the_certificate(options.con)
    kept = Path.home() / "Library/Application Support/Lume/Firma" / f"{digest[:16]}-{certificate[:16]}"
    kept.mkdir(parents=True, exist_ok=True)
    with (kept / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            stop("Ya está abierto en otra ventana.")
        signed = kept / source.name
        if not signed.exists():
            say(f"Firmando Lume {version} con {name}. Si el Mac pide tu contraseña, es para usar ese certificado.")
            with tempfile.TemporaryDirectory(prefix="lume-") as work:
                sign(source, signed, certificate, Path(work))
        check(signed, version, approved=False)
        say("Firmado.")
        if options.sin_apple:
            print(signed)
            return
        with tempfile.TemporaryDirectory(prefix="lume-") as work:
            enter_apple(team)
            ask_apple(signed, kept / "request")
            image = Path(work) / source.name
            shutil.copyfile(signed, image)
            quietly("/usr/bin/xcrun", "stapler", "staple", image)
            check(image, version, approved=True)
            final = HERE / "Aprobado por Apple" / source.name
            final.parent.mkdir(exist_ok=True)
            half = final.with_suffix(".half")
            shutil.copyfile(image, half)
            half.replace(final)
    say(f"Apple ha aprobado Lume {version}. Este es el instalador que se publica:")
    print(final)
    run("/usr/bin/open", "-R", final)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        stop(f"No se ha podido terminar: {error}", error.stdout if isinstance(error.stdout, str) else "")
    except (OSError, ValueError, KeyError) as error:
        stop(f"No se ha podido terminar: {error}")
