import base64
import datetime
import json
import pathlib
import re
import sys

PLATFORMS = [
    (r"ZumZum_aarch64\.app\.tar\.gz", ["darwin-aarch64", "darwin-aarch64-app"]),
    (r"ZumZum_x64\.app\.tar\.gz", ["darwin-x86_64", "darwin-x86_64-app"]),
    (r"ZumZum_[0-9][0-9A-Za-z.\-]*_amd64\.AppImage", ["linux-x86_64", "linux-x86_64-appimage"]),
    (r"ZumZum_[0-9][0-9A-Za-z.\-]*_amd64\.deb", ["linux-x86_64-deb"]),
    (r"ZumZum-[0-9][0-9A-Za-z.\-]*-1\.x86_64\.rpm", ["linux-x86_64-rpm"]),
    (r"ZumZum_[0-9][0-9A-Za-z.\-]*_x64-setup\.exe", ["windows-x86_64", "windows-x86_64-nsis"]),
]

NOTES = "Baixe pelo seu ZumZum, em Conexões. O app se atualiza sozinho; no .deb e no .rpm, ele pede a senha do computador."
SAFE_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$")


REQUIRED_KEYS = ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"]


def validate(manifest: dict) -> None:
    if not SAFE_VERSION.match(manifest["version"]):
        raise SystemExit("version fora de semver")
    datetime.datetime.fromisoformat(manifest["pub_date"].replace("Z", "+00:00"))
    for key in REQUIRED_KEYS:
        if key not in manifest["platforms"]:
            raise SystemExit(f"faltou a plataforma {key}")
    for key, entry in manifest["platforms"].items():
        if set(entry) != {"url", "signature"}:
            raise SystemExit(f"{key} precisa de url e signature")
        if not entry["url"].startswith("https://github.com/"):
            raise SystemExit(f"{key} com url inesperada")
        try:
            decoded = base64.b64decode(entry["signature"], validate=True).decode("utf-8")
        except ValueError:
            raise SystemExit(f"{key} com assinatura ilegível")
        if not decoded.startswith("untrusted comment:") or "trusted comment:" not in decoded:
            raise SystemExit(f"{key} com assinatura que não é minisign")


def find(folder: pathlib.Path, pattern: str) -> pathlib.Path:
    matches = [path for path in folder.iterdir() if path.is_file() and re.fullmatch(pattern, path.name)]
    if len(matches) != 1:
        raise SystemExit(f"esperava 1 arquivo para {pattern}, achei {len(matches)}")
    return matches[0]


def build(folder: pathlib.Path, version: str, repository: str, tag: str, now: datetime.datetime) -> dict:
    if not SAFE_VERSION.match(version):
        raise SystemExit(f"versão inválida: {version}")
    platforms = {}
    for pattern, keys in PLATFORMS:
        package = find(folder, pattern)
        signature = package.with_name(f"{package.name}.sig")
        if not signature.is_file() or not signature.read_text().strip():
            raise SystemExit(f"faltou a assinatura de {package.name}")
        entry = {"signature": signature.read_text().strip(), "url": f"https://github.com/{repository}/releases/download/{tag}/{package.name}"}
        for key in keys:
            platforms[key] = entry
    return {"version": version, "notes": NOTES, "pub_date": now.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z"), "platforms": platforms}


if __name__ == "__main__":
    folder, version, repository, tag = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
    manifest = build(folder, version, repository, tag, datetime.datetime.now(datetime.timezone.utc))
    validate(manifest)
    print(json.dumps(manifest, indent=2, ensure_ascii=False))
