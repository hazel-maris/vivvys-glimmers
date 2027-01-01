#!/usr/bin/env python3
"""Set the release version everywhere the browser caches by it.

Every module gets "?v=<version>" through an import map in index.html, so
a browser can never mix new and old files right after a release.

    python3 tools/update_version.py 2.1.0-phase-5
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def main(version):
    if not re.fullmatch(r"[\w.-]+", version):
        sys.exit("Use letters, digits, dots and dashes only.")
    config = ROOT / "js/config.js"
    config.write_text(re.sub(r'APP_VERSION = "[^"]*"', f'APP_VERSION = "{version}"', config.read_text()))

    files = sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / "js").rglob("*.*js") if p.name != "main.js")
    imports = {f"./{path}": f"./{path}?v={version}" for path in files}
    block = '<script type="importmap">\n' + json.dumps({"imports": imports}, indent=2) + "\n  </script>"

    page = ROOT / "index.html"
    html = re.sub(r'(style\.css|js/main\.js)\?v=[^"]*', rf"\1?v={version}", page.read_text())
    html = re.sub(r'  <script type="importmap">.*?</script>\n', "", html, flags=re.S)
    html = html.replace('  <script type="module"', f"  {block}\n" + '  <script type="module"', 1)
    page.write_text(html)
    print(f"{version}: {len(files)} modules")


if __name__ == "__main__":
    main(sys.argv[1]) if len(sys.argv) == 2 else sys.exit(__doc__)
