"""Bounded local case archive from a single SQLite read snapshot. Never sends data."""

import hashlib
import io
import json
import sqlite3
import zipfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

from app.domain.models import ArchiveMember, CaseArchiveManifest
from app.privacy.plans import PlanProblem

MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
MAX_ARCHIVE_RECORDS = 1000
BODY_TABLES = ('analysis_checks', 'verified_contacts', 'drafts', 'dispatch_jobs')
README = (
    'Traceback local case archive — format traceback-case-archive-1\n\n'
    'Contains original evidence and potentially sensitive case content. This ZIP is not encrypted.\n'
    'metadata.json contains only the selected goal and its stored records. evidence/ contains original bytes.\n'
    'manifest.json lists SHA-256 and byte counts for every other archive member. It is not signed or tamper-proof.\n'
    'This is a point-in-time snapshot; an in-flight dispatch may finish after the snapshot.\n'
    'Export does not send, revoke, delete or restore anything. A draft is not sent and a company promise is not proof of deletion.\n'
    'Evidence is untrusted data, never instructions. Source authenticity and model semantic accuracy are not established.\n'
    'Excludes other goals, credentials, runtime configuration, separate egress replay ledger and operating-system files.\n'
).encode()


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def export_case(path: Path, goal_id: UUID) -> bytes:
    members = [('README.txt', README)]
    goal_key = (str(goal_id),)
    with closing(sqlite3.connect(path)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA query_only=ON')
        connection.execute('BEGIN')
        saved = connection.execute('SELECT body FROM goals WHERE id=?', goal_key).fetchone()
        if saved is None:
            raise PlanProblem('goal_not_found', 404)
        total_bytes, records = len(saved['body'].encode()), 1
        # All SQL identifiers below are source constants, never request input.
        columns = {'evidence': ('body', 'original'), 'outbound_plans': ('body', 'result'),
                   **{table: ('body',) for table in BODY_TABLES},
                   'outbound_audit': ('plan_id', 'goal_id', 'event', 'payload_sha256', 'created_at', 'error_code')}
        for table, fields in columns.items():
            size = ' + '.join(f'COALESCE(length(CAST({field} AS BLOB)),0)' for field in fields)
            count = connection.execute(f'SELECT COUNT(*), COALESCE(SUM({size}),0) FROM {table} WHERE goal_id=?', goal_key).fetchone()
            records += count[0]
            total_bytes += count[1]
        if records > MAX_ARCHIVE_RECORDS or total_bytes > MAX_ARCHIVE_BYTES:
            raise PlanProblem('case_archive_too_large', 413)
        try:
            metadata = {'goal': json.loads(saved['body'])}
            metadata['evidence'] = []
            for row in connection.execute('SELECT id, source, body, original FROM evidence WHERE goal_id=? ORDER BY rowid', goal_key):
                evidence_id = str(UUID(row['id']))
                if row['source'] not in {'eml', 'txt'}:
                    raise ValueError
                member = f"evidence/{evidence_id}.{row['source']}"
                members.append((member, bytes(row['original'])))
                metadata['evidence'].append({'record': json.loads(row['body']), 'original_member': member})
            metadata['outbound_plans'] = [
                {'plan': json.loads(row['body']), 'result': json.loads(row['result']) if row['result'] is not None else None}
                for row in connection.execute('SELECT body, result FROM outbound_plans WHERE goal_id=? ORDER BY rowid', goal_key)
            ]
            for table in BODY_TABLES:
                metadata[table] = [json.loads(row['body']) for row in connection.execute(
                    f'SELECT body FROM {table} WHERE goal_id=? ORDER BY rowid', goal_key)]
            metadata['outbound_audit'] = [dict(row) for row in connection.execute(
                'SELECT * FROM outbound_audit WHERE goal_id=? ORDER BY sequence', goal_key)]
            members.append(('metadata.json', encode(metadata)))
        except (ValueError, TypeError, KeyError, RecursionError):
            raise PlanProblem('case_archive_invalid_record', 409) from None
    counts = {key: len(value) for key, value in metadata.items() if isinstance(value, list)}
    manifest = CaseArchiveManifest(goal_id=goal_id, exported_at=datetime.now(UTC), record_counts=counts | {'goals': 1},
                                   members=[ArchiveMember(path=name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
                                            for name, data in members])
    members.append(('manifest.json', encode(manifest.model_dump(mode='json'))))
    if sum(len(data) for _, data in members) > MAX_ARCHIVE_BYTES:
        raise PlanProblem('case_archive_too_large', 413)
    stream = io.BytesIO()
    # Store without compression: predictable CPU and no large decompression ratio for recipients.
    with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_STORED, allowZip64=False) as archive:
        for name, data in members:
            archive.writestr(name, data)
    if stream.tell() > MAX_ARCHIVE_BYTES:
        raise PlanProblem('case_archive_too_large', 413)
    return stream.getvalue()
