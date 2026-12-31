import json
import os
import pathlib
import re

CARGO = pathlib.Path("desktop/app/Cargo.toml")
SECTION = "[package.metadata.packager]\n"
RELEASE_NEEDS = ["AVEIA_APP_ID", "AVEIA_APP_PUBLISHER", "AVEIA_APP_RELEASES", "AVEIA_UPDATER_PUBLIC_KEY"]
APP_ID = re.compile(r"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")
REPOSITORY = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def with_field(section: str, name: str, value) -> str:
    line = f"{name} = {json.dumps(value, ensure_ascii=False)}\n"
    changed, found = re.subn(rf"(?m)^{name} = .*\n", lambda _: line, section)
    return changed if found else section + line


def rewritten(text: str, app_id: str, publisher: str, repository: str) -> str:
    head, section, rest = text.partition(SECTION)
    if not section:
        raise SystemExit("Cargo.toml has no packager section")
    fields, separator, tail = rest.partition("\n[")
    fields += "\n" if not fields.endswith("\n") else ""
    if app_id:
        if not APP_ID.match(app_id):
            raise SystemExit("AVEIA_APP_ID must look like com.example.app")
        fields = with_field(fields, "identifier", app_id)
    if publisher:
        fields = with_field(with_field(fields, "publisher", publisher), "authors", [publisher])
    if repository:
        if not REPOSITORY.match(repository):
            raise SystemExit("AVEIA_APP_RELEASES must look like owner/repository")
        fields = with_field(fields, "homepage", f"https://github.com/{repository}")
    return head + section + fields + separator + tail


def main() -> None:
    values = {name: os.environ.get(name, "").strip() for name in RELEASE_NEEDS}
    missing = [name for name, value in values.items() if not value]
    if missing and os.environ.get("GITHUB_REF", "").startswith("refs/tags/desktop-v"):
        raise SystemExit(f"a release needs its own identity, missing: {', '.join(missing)}")
    CARGO.write_text(rewritten(CARGO.read_text("utf-8"), values["AVEIA_APP_ID"], values["AVEIA_APP_PUBLISHER"], values["AVEIA_APP_RELEASES"]), "utf-8")


if __name__ == "__main__":
    main()
