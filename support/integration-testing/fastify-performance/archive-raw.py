"""Archive FM-007 raw evidence; verify every member and retain source copies.

Reporting does not require this archive. See README.md for optional raw replay.
"""

import argparse
import datetime
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile

if not __debug__:
    raise RuntimeError("archive verification requires Python assertions")


def digest(source):
    value = hashlib.sha256()
    while chunk := source.read(1024 * 1024):
        value.update(chunk)
    return value.hexdigest()


def identity(filename):
    assert filename.is_file() and not filename.is_symlink(), f"not a regular file: {filename}"
    with filename.open("rb") as source:
        return {"size": filename.stat().st_size, "sha256": digest(source)}


def verify(manifest, archive):
    assert identity(archive) == {key: manifest["archive"][key] for key in ("size", "sha256")}, "archive hash/size mismatch"
    expected = {item["path"]: item for item in manifest["files"]}
    assert len(expected) == len(manifest["files"]), "duplicate manifest path"
    seen = set()
    with tarfile.open(archive, "r:gz") as bundle:
        for member in bundle:
            name = PurePosixPath(member.name)
            assert member.isfile() and not name.is_absolute() and ".." not in name.parts, "unsafe archive member"
            assert member.name in expected and member.name not in seen, "unexpected/duplicate archive member"
            item = expected[member.name]
            assert member.size == item["size"], f"member size mismatch: {member.name}"
            with bundle.extractfile(member) as source:
                assert digest(source) == item["sha256"], f"member hash mismatch: {member.name}"
            seen.add(member.name)
    assert seen == set(expected), "missing archive members"
    return {"archive": str(archive), "files": len(seen), "bytes": sum(item["size"] for item in expected.values()), "verified": True}


def create(root, archive, measured_harness):
    manifest_file = root / "raw-manifest.json"
    assert not manifest_file.exists(), "manifest already exists; verify instead"
    assert not archive.is_relative_to(root), "archive must be outside evidence"
    assert not archive.is_relative_to(Path(__file__).resolve().parents[3]), "archive must be outside repository"
    assert root.is_dir() and measured_harness.is_dir()
    sources = {}
    for directory in sorted(root.iterdir()):
        if directory.is_dir() and (directory / "result.json").is_file():
            assert not directory.is_symlink()
            for filename in sorted(directory.iterdir()):
                if filename.name != "result.json":
                    sources[filename.relative_to(root).as_posix()] = filename
        elif directory.is_file() and (
            directory.suffix == ".log"
            or (directory.suffix == ".jsonl" and directory.name != "attempts.jsonl")
            or directory.name.startswith("host-before")
        ):
            sources[directory.name] = directory
    artifact = json.loads((root / "artifact.json").read_text())
    for name, expected in artifact["harness"].items():
        filename = measured_harness / name
        assert identity(filename)["sha256"] == expected, f"measured harness mismatch: {name}"
        sources["measured-harness/" + name] = filename
    entries = [{"path": name, **identity(filename)} for name, filename in sorted(sources.items())]
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "x:gz", compresslevel=6) as bundle:
        for name, filename in sorted(sources.items()):
            bundle.add(filename, arcname=name, recursive=False)
    manifest = {
        "schema": 1,
        "createdUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "pathBase": "Capture evidence root; measured-harness/ contains the original measured harness",
        "archive": {"path": str(archive), **identity(archive)},
        "files": entries,
    }
    result = verify(manifest, archive)
    # Recheck the preserved originals.
    with manifest_file.open("x") as target:
        target.write(json.dumps(manifest, indent=2) + "\n")
    for entry in entries:
        filename = sources[entry["path"]]
        assert identity(filename) == {key: entry[key] for key in ("size", "sha256")}, f"source changed: {filename}"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("create", "verify"))
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--archive", type=Path, help="override archive path after durable relocation")
    parser.add_argument("--measured-harness", type=Path, help="create only: preserved original measured harness directory")
    args = parser.parse_args()
    root = args.root.resolve()
    if args.action == "create":
        if not args.archive or not args.archive.is_absolute() or args.archive.is_symlink():
            parser.error("supply a fresh absolute --archive path")
        if root.is_relative_to(Path(__file__).resolve().parents[3]) or not args.root.is_absolute():
            parser.error("use an absolute external evidence root")
        if not (root / "resource-summaries.json").is_file() or not (root / "summary.json").is_file():
            parser.error("save resource summaries before archival")
        artifact = json.loads((root / "artifact.json").read_text())
        locations = artifact["locations"]
        assert root == args.root == Path(locations["OUTPUT"])
        assert args.archive == args.archive.resolve() == Path(locations["RAW_ARCHIVE"])
        assert Path(artifact["archive"]) == Path(locations["ARTIFACTS"]) / "express-image.tar.gz"
        paths = [Path(locations[key]) for key in ("STATE", "ARTIFACTS", "OUTPUT", "RAW_ARCHIVE")]
        paths.append(Path(__file__).resolve().parents[3])
        for i, first in enumerate(paths):
            assert first.is_absolute() and first.resolve() == first
            for second in paths[i + 1:]:
                assert not first.is_relative_to(second) and not second.is_relative_to(first)
        assert not (Path(locations["STATE"]) / ".fm007-ownership.json").exists(), "clean first"
        if artifact.get("captureFormat") != "F1-express-v1":
            parser.error("create requires fresh F1 evidence")
        if args.measured_harness is None:
            parser.error("--measured-harness is required for create")
        result = create(root, args.archive.resolve(), args.measured_harness.resolve())
    else:
        manifest = json.loads((root / "raw-manifest.json").read_text())
        result = verify(manifest, args.archive or Path(manifest["archive"]["path"]))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
