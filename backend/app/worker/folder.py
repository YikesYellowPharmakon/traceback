"""Explicit synthetic-only folder scan; no recursive traversal or cloud authorization."""

import os
import stat
from pathlib import Path
from uuid import UUID

from app.evidence_store import EvidenceStore
from app.ingest.parser import MAX_BYTES, ImportProblem, parse_document
from app.privacy.plans import PlanProblem
from app.store import GoalStore


def scan_synthetic_folder(path: Path, goal_id: UUID, goals: GoalStore, evidence: EvidenceStore) -> dict[str, int]:
    goal = goals.get(goal_id)
    if goal is None or 'manual_import' not in goal.allowed_sources:
        raise PlanProblem('manual_import_goal_required', 403)
    try:
        directory = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        raise PlanProblem('plain_directory_required', 422) from None
    totals = {'imported': 0, 'duplicates': 0, 'rejected': 0}
    # Open relative to the held directory descriptor: swapping the directory path
    # after authorization cannot redirect reads into a different directory.
    try:
        for name in os.listdir(directory):
            source = Path(name).suffix.lower()[1:]
            if source not in {'eml', 'txt'}:
                continue
            if len(name) > 120 or any(ord(x) < 32 or ord(x) == 127 or x == '\\' for x in name):
                totals['rejected'] += 1
                continue
            try:
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                with os.fdopen(fd, 'rb') as stream:
                    before = os.fstat(stream.fileno())
                    if not stat.S_ISREG(before.st_mode) or before.st_size > MAX_BYTES:
                        raise ImportProblem('unsupported_file')
                    raw = stream.read(MAX_BYTES + 1)
                    after = os.fstat(stream.fileno())
                    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                        raise ImportProblem('file_changed_during_read')
                parsed = parse_document(raw, source)
                result = evidence.save(goal_id, name, source, raw, parsed)
                totals['duplicates' if result.duplicate else 'imported'] += 1
            except (OSError, ImportProblem):
                totals['rejected'] += 1
    finally:
        os.close(directory)
    return totals
