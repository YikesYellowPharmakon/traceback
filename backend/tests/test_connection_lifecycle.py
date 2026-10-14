"""Long-lived services must release database handles without waiting for GC."""

import importlib.util
import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest
from app.domain.models import GoalCreate
from app.egress.main import ReplayLedger
from app.providers.relay import RelayRequest
from app.store import GoalStore

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('connection_workbench', ROOT / 'scripts/synthetic_workbench.py')
workbench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workbench)


@pytest.fixture
def connections(monkeypatch):
    original = sqlite3.connect
    retained = []  # Deliberately prevent GC from masking a missing close().

    class TrackedConnection(sqlite3.Connection):
        closed = False
        fail_insert = False

        def close(self):
            super().close()
            self.closed = True

        def execute(self, sql, parameters=()):
            cursor = super().execute(sql, parameters)
            if self.fail_insert and sql.startswith('INSERT INTO goals'):
                raise RuntimeError('synthetic failure after insert')
            return cursor

    def connect(*args, **kwargs):
        connection = original(*args, factory=TrackedConnection, **kwargs)
        retained.append(connection)
        return connection

    monkeypatch.setattr(sqlite3, 'connect', connect)
    yield retained, TrackedConnection
    # Cleanup even when a regression leaves a main-thread handle open.
    for connection in retained:
        if not connection.closed:
            try:
                connection.close()
            except sqlite3.ProgrammingError:
                pass


def test_complete_synthetic_workflow_closes_every_store_connection(tmp_path, connections):
    retained, _ = connections
    workbench.seed(tmp_path / 'synthetic-workbench')
    assert retained
    assert all(connection.closed for connection in retained)


def test_failure_rolls_back_before_close_and_next_write_commits(tmp_path, connections):
    retained, tracked = connections
    store = GoalStore(tmp_path / 'synthetic.sqlite')
    store.initialize()
    data = GoalCreate(company='Synthetic Shop', account_ref='synthetic-account',
                      stop_scope=['Marketing emails'], preserve_scope=['Order receipts'], allowed_sources=[])
    tracked.fail_insert = True
    with pytest.raises(RuntimeError, match='synthetic failure'):
        store.create(data)
    assert all(connection.closed for connection in retained)
    tracked.fail_insert = False
    assert store.list(10, 0) == []
    goal = store.create(data)
    assert store.get(goal.id) == goal
    assert all(connection.closed for connection in retained)


def test_relay_claim_commits_once_and_duplicate_return_closes_connection(tmp_path, connections):
    retained, _ = connections
    ledger = ReplayLedger(tmp_path / 'synthetic-relay.sqlite')
    ledger.initialize()
    request = RelayRequest(dispatch_id=uuid4(), provider='tavily', payload_json='{}', payload_sha256='a' * 64)
    assert ledger.claim(request) is True
    assert ledger.claim(request) is False
    assert all(connection.closed for connection in retained)
