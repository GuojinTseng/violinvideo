"""Validate Page-OMR requirements without auditing unrelated system packages."""
from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement

ROOT = Path(__file__).resolve().parent


def check(requirement: str) -> None:
    req = Requirement(requirement)
    if req.marker and not req.marker.evaluate({"extra": ""}):
        return
    version = metadata.version(req.name)
    if req.specifier and not req.specifier.contains(version, prereleases=True):
        raise RuntimeError(f"{req.name} {version} does not satisfy {req.specifier}")


for line in metadata.requires("page-omr") or []:
    check(line)
for line in (ROOT / "constraints.txt").read_text().splitlines():
    line = line.strip()
    if line and not line.startswith("#"):
        check(line)

from omr.models.factory import build_model  # noqa: E402,F401
from omr.inference.repair import repair_kern_prediction  # noqa: E402,F401
import mcr  # noqa: E402,F401

print("Page-OMR dependencies and model/metric imports: OK", flush=True)
