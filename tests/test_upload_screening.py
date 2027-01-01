"""T09: malicious uploads are rejected, locks hold, recent history survives."""
import os
from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest

from src.backup_recovery.exceptions import BackupRecoveryError, ThreatLockError
from src.backup_recovery.service import BackupRecoveryService


@pytest.fixture
def svc(tmp_path, monkeypatch):
    monkeypatch.delenv("CLAMAV_HOST", raising=False)
    s = BackupRecoveryService.__new__(BackupRecoveryService)
    s.config = MagicMock(allowed_extensions=None, max_file_size_bytes=10**7,
                         sandbox_root=tmp_path, max_versions_per_file=1,
                         min_retention_days=7)
    s.guard = MagicMock()
    s.guard.resolve_sandbox_path.side_effect = lambda sid, rel: tmp_path.resolve() / sid / rel
    s.metadata, s.storage, s.logger = MagicMock(), MagicMock(), MagicMock()
    s._authorize_student_scope = MagicMock()
    return s


def upload(s, name, data, **kw):
    return s.register_and_backup_upload(
        MagicMock(actor_id="stu1"), student_id="stu1", filename=name, content=data, **kw)


def test_t09_rejected_upload_writes_nothing(svc, tmp_path):
    with pytest.raises(BackupRecoveryError) as err:
        upload(svc, "notes.txt", os.urandom(4096))
    assert err.value.error_code == "UPLOAD_REJECTED"
    assert not (tmp_path / "stu1").exists()
    svc.storage.put_object.assert_not_called()


def test_t09_locked_file_refuses_upload(svc, tmp_path):
    svc.metadata.get_tracked_file.return_value = MagicMock(student_id="stu1", threat_locked=True)
    with pytest.raises(ThreatLockError):
        upload(svc, "notes.txt", b"hello", file_id="file_abc")
    assert not (tmp_path / "stu1").exists()


def test_t09_recent_versions_are_not_pruned(svc):
    now = datetime.now(timezone.utc).isoformat()
    svc.metadata.list_backup_versions.return_value = [
        MagicMock(status="ACTIVE", is_pinned=False, version_id=f"v{i}", created_at=now)
        for i in range(5)]
    assert svc._enforce_retention(MagicMock(), correlation_id="c") == 0
    svc.storage.delete_object.assert_not_called()
