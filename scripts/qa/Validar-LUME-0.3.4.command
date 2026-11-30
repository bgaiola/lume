#!/usr/bin/python3
"""Submit the pre-signed pilot to Apple using the owner's local notarytool profile."""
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

ROOT = Path(__file__).resolve().parent
NAME = "Lume_0.3.4_aarch64.dmg"
DIGEST = "9abe3f6924ecc5ec33ed02d3967c3d1c6d014b4298c0d672a8f4295ed1c0930f"
TEAM = "2763H2PJK8"
PROFILE = os.environ.get("LUME_NOTARY_PROFILE", "LUME")
APPLE_SIGNER = f'anchor apple generic and certificate leaf[subject.OU] = "{TEAM}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'

def run(*args, **options):
    return subprocess.run(args, check=True, **options)

@contextmanager
def mounted(image, mount):
    run("/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image, stdout=subprocess.DEVNULL)
    try:
        yield mount / "Lume.app"
    finally:
        run("/usr/bin/hdiutil", "detach", mount, stdout=subprocess.DEVNULL)

def verify(image, mount, notarized=False):
    run("/usr/bin/codesign", "--verify", "--strict", '-R=identifier "app.lume.desktop.dmg" and ' + APPLE_SIGNER, image)
    with mounted(image, mount) as app:
        run("/usr/bin/codesign", "--verify", "--strict", "--deep", '-R=identifier "app.lume.desktop" and ' + APPLE_SIGNER, app)
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        if info["CFBundleShortVersionString"] != "0.3.4":
            raise SystemExit("Versão incorreta dentro do instalador.")
        run("/usr/bin/lipo", app / "Contents/MacOS" / info["CFBundleExecutable"], "-verify_arch", "arm64")
        if notarized:
            run("/usr/sbin/spctl", "--assess", "--type", "execute", app)
    if notarized:
        run("/usr/bin/xcrun", "stapler", "validate", image)
        run("/usr/sbin/spctl", "--assess", "--type", "open", "--context", "context:primary-signature", image)

def account():
    csr = ROOT / "LUME-Developer-ID.certSigningRequest"
    if csr.is_file():
        result = subprocess.run(["/usr/bin/openssl", "req", "-in", csr, "-noout", "-subject", "-nameopt", "RFC2253"], capture_output=True, text=True)
        match = re.search(r"emailAddress=([^,\s]+)", result.stdout)
        if match:
            return match[1]
    return ""

def authorize():
    if subprocess.run(["/usr/bin/xcrun", "notarytool", "history", "--keychain-profile", PROFILE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        return
    email = account()
    prompt = f"Conta Apple [{email}] (Enter para confirmar): " if email else "E-mail da sua conta Apple: "
    email = input(prompt).strip() or email
    if not email:
        raise SystemExit("Faltou o e-mail da conta Apple.")
    print("Em account.apple.com, abra Início de sessão e segurança > Senhas específicas de app. Gere uma para LUME e digite-a quando a ferramenta da Apple pedir.", flush=True)
    run("/usr/bin/open", "https://account.apple.com/")
    run("/usr/bin/xcrun", "notarytool", "store-credentials", PROFILE, "--apple-id", email, "--team-id", TEAM)

def notary(*args):
    result = run("/usr/bin/xcrun", "notarytool", *args, "--keychain-profile", PROFILE, "--output-format", "plist", stdout=subprocess.PIPE)
    return plistlib.loads(result.stdout)

def approval(image, state):
    saved = state / "submission"
    if saved.exists():
        submission = str(uuid.UUID(saved.read_text().strip()))
    else:
        submission = str(uuid.UUID(notary("submit", image)["id"]))
        pending = saved.with_suffix(".tmp")
        pending.write_text(submission)
        pending.replace(saved)
    status = notary("info", submission)["status"]
    while status == "In Progress":
        print("A Apple está verificando o instalador. Pode deixar esta janela aberta. Se fechar, abra este arquivo de novo para acompanhar o mesmo pedido.", flush=True)
        subprocess.run(["/usr/bin/xcrun", "notarytool", "wait", submission, "--keychain-profile", PROFILE, "--timeout", "30m"])
        status = notary("info", submission)["status"]
        if status == "In Progress":
            print("A análise continua. Aguardando a resposta da Apple.", flush=True)
    if status != "Accepted":
        raise SystemExit(f"A Apple devolveu {status} para o pedido {submission}. O instalador não foi liberado.")

def main():
    if sys.platform != "darwin":
        raise SystemExit("Abra este arquivo no seu Mac.")
    if sys.argv[1:] not in ([], ["--check"]):
        raise SystemExit("Uso: Validar-LUME.command [--check]")
    os.umask(0o077)
    if not os.environ.get("DEVELOPER_DIR") and Path("/Applications/Xcode.app/Contents/Developer/usr/bin/notarytool").is_file():
        os.environ["DEVELOPER_DIR"] = "/Applications/Xcode.app/Contents/Developer"
    source = ROOT / "Assinatura" / NAME
    if not source.is_file():
        raise SystemExit("Abra este arquivo na pasta compartilhada LUME, ao lado da pasta Assinatura.")
    with tempfile.TemporaryDirectory(prefix="lume-apple-") as workdir:
        work = Path(workdir)
        mount = work / "mount"
        mount.mkdir()
        image = work / NAME
        shutil.copyfile(source, image)
        if hashlib.sha256(image.read_bytes()).hexdigest() != DIGEST:
            raise SystemExit("O arquivo difere do instalador assinado que foi testado.")
        verify(image, mount)
        print("Assinaturas do instalador e do LUME verificadas.", flush=True)
        if sys.argv[1:] == ["--check"]:
            return
        run("/usr/bin/xcrun", "--find", "notarytool", stdout=subprocess.DEVNULL)
        state = Path.home() / "Library/Application Support/LUME/Notarizacao" / DIGEST
        state.mkdir(parents=True, exist_ok=True)
        with (state / "lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise SystemExit("A validação já está aberta em outra janela.")
            final = ROOT / "Antonio" / NAME
            if not final.exists():
                authorize()
                approval(image, state)
                run("/usr/bin/xcrun", "stapler", "staple", image)
                verify(image, mount, notarized=True)
                final.parent.mkdir(exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=final.parent, prefix=".lume-", delete=False) as f:
                    pending = Path(f.name)
                try:
                    shutil.copyfile(image, pending)
                    pending.chmod(0o644)
                    pending.replace(final)
                finally:
                    if pending.exists():
                        pending.unlink()
            else:
                verify(final, mount, notarized=True)
            print(f"Aprovado pela Apple. Abra este instalador no seu Mac:\n{final}", flush=True)
            run("/usr/bin/open", "-R", final)

if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        sys.exit(f"Validação interrompida: {error}")
