#!/usr/bin/env python3
"""Install the pinned TinyASR runtime and selected speech models for local inference.

Requires Python 3.9+, a recent rustc (tested with 1.101.0), a system linker and curl.
An offline cache contains up/LICENSE, up/src/**/*.rs and the selected *.gz files.
Both cache and network inputs must match the checksums in tinyasr/manifest.json.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

SCRIPTS = Path(__file__).resolve().parent
BRIDGE = SCRIPTS / "tinyasr"
DEFAULT_PACK = "en-es-it-pt"
AUXILIARY = ("silero_vad.onnx.gz", "tinylid.bin.gz")
PACK_SUFFIX = ".tzf.gz"


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def acquire(path, url, expected, cached):
    path.parent.mkdir(parents=True, exist_ok=True)
    size = expected["size"]
    if cached is not None:
        if not cached.is_file() or cached.stat().st_size != size:
            raise ValueError(f"Missing or incomplete cached file {cached}")
        shutil.copyfile(cached, path)
    else:
        subprocess.run(
            [
                "curl", "--disable", "--fail", "--silent", "--show-error", "--location",
                "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "8",
                "--connect-timeout", "15", "--max-time", "180", "--retry", "2",
                "--retry-max-time", "300", "--max-filesize", str(size),
                "--output", str(path), url,
            ],
            check=True,
            timeout=500,
        )
    if path.stat().st_size != size or sha256(path) != expected["sha256"]:
        raise ValueError(f"Size or SHA-256 mismatch for {path.name}")


def build(rustc, work, stage):
    # No package manager, build scripts, platform-specific target flags or network access.
    common = [rustc, "--edition=2024", "-C", "opt-level=3"]
    shutil.copyfile(BRIDGE / "main.rs", work / "main.rs")
    subprocess.run(
        [*common, "--cfg", 'feature="std"', "--crate-name", "tinyasr", "--crate-type",
         "rlib", "up/src/lib.rs", "-o", "libtinyasr.rlib"],
        cwd=work, check=True, timeout=600,
    )
    subprocess.run(
        [*common, "--extern", "tinyasr=libtinyasr.rlib", "main.rs",
         "-o", str(stage / "tinyasr-cli")],
        cwd=work, check=True, timeout=300,
    )


def install(args, manifest, selected):
    output = args.output.absolute()
    if output.is_symlink() or (output.exists() and (not output.is_dir() or any(output.iterdir()))):
        raise ValueError(f"Choose an empty or new directory. Existing files in {output} are preserved.")
    if not (BRIDGE / "main.rs").is_file():
        raise ValueError("Missing local scripts/tinyasr/main.rs adapter")
    compiler = shutil.which(args.rustc)
    if compiler is None:
        raise ValueError("Rust compiler not found. Set --rustc to the rustc executable.")
    rustc = os.path.abspath(compiler)
    source_rev, model_rev = manifest["sourceRevision"], manifest["modelRevision"]
    if not all(re.fullmatch("[a-f0-9]{40}", rev) for rev in (source_rev, model_rev)):
        raise ValueError("Invalid TinyASR revision")
    source_url = f"https://raw.githubusercontent.com/dkaraush/tinyasr/{source_rev}"
    models_url = f"https://huggingface.co/TelegramMessenger/TinyASR/resolve/{model_rev}/models"
    assets = [*AUXILIARY, *(name + PACK_SUFFIX for name in sorted(selected))]
    output.parent.mkdir(parents=True, exist_ok=True)
    # Sibling staging keeps publication atomic. A partial fetch or failed build leaves no runtime.
    with tempfile.TemporaryDirectory(prefix=".tinyasr-", dir=output.parent) as temp:
        work = Path(temp)
        stage = work / "install"
        stage.mkdir(mode=0o700)

        def fetch(name):
            if name in assets:
                relative = Path(name)
                url = f"{models_url}/{name}"
                meta = manifest["models"][name]
            else:
                if name != "LICENSE" and not re.fullmatch(r"src/(?:[a-z0-9_]+/)*[a-z0-9_]+\.rs", name):
                    raise ValueError("Invalid source name")
                relative = Path("up") / name
                url = f"{source_url}/{name}"
                meta = manifest["sources"][name]
            acquire(work / relative, url, meta, args.cache / relative if args.cache else None)

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(fetch, [*manifest["sources"], *assets]))

        for name in assets:
            # Decompress only the pinned data, never paths embedded in a gzip header.
            with gzip.open(work / name, "rb") as src, (stage / name[:-3]).open("xb") as dst:
                shutil.copyfileobj(src, dst, length=1024 * 1024)
        shutil.copyfile(work / "up" / "LICENSE", stage / "LICENSE")
        build(rustc, work, stage)
        stamp = hashlib.sha256(f"{source_rev}:{model_rev}\n".encode())
        for path in sorted(stage.iterdir()):
            stamp.update(f"{path.name}:{sha256(path)}\n".encode())
        (stage / "VERSION").write_text(stamp.hexdigest() + "\n", encoding="ascii")
        stage.rename(output)
    print(f"Installed TinyASR in {output} with packs {', '.join(sorted(selected))}")
    print(f"VERSION {stamp.hexdigest()}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--output", type=Path, default=SCRIPTS.parent / "vendor" / "tinyasr",
                        help="Fresh runtime directory (default vendor/tinyasr)")
    parser.add_argument("--rustc", default=os.environ.get("RUSTC", "rustc"))
    parser.add_argument("--cache", type=Path, help="Read verified inputs from disk only")
    parser.add_argument("--list-packs", action="store_true", help="List available model names")
    parser.add_argument("--packs", nargs="+", default=[], metavar="PACK",
                        help="Additional packs separated by spaces or commas, e.g. en-ru-uk fr-de")
    args = parser.parse_args()
    manifest = json.loads((BRIDGE / "manifest.json").read_text(encoding="utf-8"))
    packs = {name.removesuffix(PACK_SUFFIX) for name in manifest["models"]
             if re.fullmatch(r"[a-z]{2,3}(?:-[a-z]{2,3})*\.tzf\.gz", name)}
    if args.list_packs:
        print("\n".join(sorted(packs)))
        return
    selected = {DEFAULT_PACK} | {pack for item in args.packs for pack in item.split(",")}
    if not selected <= packs:
        parser.error(f"Unknown pack {sorted(selected - packs)}. See --list-packs.")
    try:
        install(args, manifest, selected)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"TinyASR installation failed. {error}\n")


if __name__ == "__main__":
    main()
