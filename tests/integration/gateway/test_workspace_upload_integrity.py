"""经真实 Gateway、Backend 和接收进程验证恢复证明与排他发布。"""

from __future__ import annotations

import hashlib
import json
import os
import signal
import time
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import httpx
import psutil
import pytest

from app.services.infrastructure.workspace_files.receiving import wire_chunk_hash
from tests.harness.python.run_context import TestRunContext
from tests.support.processes.gateway import (
    LOCAL_TOKEN_HEADERS,
    GatewayProcess,
    close_gateway_process,
    start_gateway_process,
)

TRANSFER = "/api/v1/workspace/files/transfers"
CHUNKS = (b"a" * 2**20, b"b" * 2**20, "最后一片".encode())


@pytest.fixture
def local_gateway(unused_tcp_port: int) -> Iterator[tuple[TestRunContext, GatewayProcess]]:
    context = TestRunContext.from_test_file(Path(__file__)).prepare()
    gateway = start_gateway_process(
        workspace_root=context.workspace_root,
        default_backend_url=None,
        port=unused_tcp_port,
        boxteam_home=context.boxteam_home,
        artifacts_dir=context.artifacts_dir,
        extra_env={"LITELLM_LOCAL_MODEL_COST_MAP": "true"},
    )
    try:
        yield context, gateway
    finally:
        close_gateway_process(gateway)


@pytest.mark.skipif(os.name != "posix", reason="该场景分别核验 POSIX SIGTERM 和 SIGKILL")
def test_up2k_restart_and_exclusive_publication(
    local_gateway: tuple[TestRunContext, GatewayProcess],
) -> None:
    context, gateway = local_gateway
    observations = []
    with httpx.Client(base_url=f"http://127.0.0.1:{gateway.port}", headers=LOCAL_TOKEN_HEADERS,
                      timeout=20, trust_env=False) as client:
        target = client.get("/api/gateway/workspaces").raise_for_status().json()["data"]["items"][0]
        client.headers.update({"X-BoxTeam-Workspace-Id": target["workspace_id"],
                               "X-BoxTeam-Target-Gateway-Id": target["gateway_id"],
                               "X-Request-ID": "workspace-upload-integrity"})

        def post(path, **kwargs):
            response = client.post(path, **kwargs)
            assert response.headers["X-Request-ID"] == "workspace-upload-integrity"
            return response.raise_for_status().json()["data"]

        def terminal(path):
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                receipt = client.get(path).raise_for_status().json()["data"]
                if receipt["state"] in {"committed", "rejected"}:
                    return receipt
                time.sleep(0.02)
            pytest.fail(f"发布没有终态: {receipt}")

        for stopped_by, conflict in ((signal.SIGTERM, False), (signal.SIGKILL, True)):
            folder = context.workspace_root / stopped_by.name
            folder.mkdir()
            target_path = folder / "测试.bin"
            listing = client.get("/api/v1/workspace/files", params={"path": folder.name}).raise_for_status().json()["data"]
            operation = "op_" + uuid4().hex
            operation_url = f"{TRANSFER}/{operation}"
            part_url = operation_url + "/parts/0/"
            hashes = [wire_chunk_hash(content) for content in CHUNKS]
            upload = {"client_id": uuid4().hex, "files": [{
                "path": target_path.name, "size": sum(map(len, CHUNKS)), "hashes": hashes,
            }]}
            intent = {"client_operation_id": operation, "client_sequence": 1,
                      "directory_key": listing["directory_key"],
                      "expected_directory_revision": listing["directory_revision"]}
            assert post(TRANSFER, params={"path": folder.name}, json={**upload, "intent": intent})["state"] == "receiving"
            sender = {"X-BoxTeam-Upload-Sender": post(operation_url + "/claim", json=upload)["sender"]}
            assert post(part_url + "handshake", headers=sender)["missing"] == hashes
            post(part_url + "chunk", headers={**sender, "X-BoxTeam-Upload-Hash": hashes[0]}, content=CHUNKS[0])
            assert not target_path.exists()
            receiver, = [child for child in psutil.Process(gateway.process.pid).children()
                         if "copyparty" in child.cmdline()]
            assert "--no-fpool" in receiver.cmdline()
            receiver.send_signal(stopped_by)
            stop_deadline = time.monotonic() + 8
            while receiver.is_running() and receiver.status() != psutil.STATUS_ZOMBIE:
                assert time.monotonic() < stop_deadline, "copyparty 未完成进程退出"
                time.sleep(0.02)
            new_sender = {"X-BoxTeam-Upload-Sender": post(operation_url + "/claim", json=upload)["sender"]}
            recovered = post(part_url + "handshake", headers=new_sender)["missing"]
            assert recovered[-2:] == hashes[-2:]
            assert set(recovered) <= set(hashes)
            assert client.post(part_url + "handshake", headers=sender).status_code == 409
            if conflict:
                target_path.write_bytes(b"external owner")
            # 缺失快照可以要求重发首片。已经完整接收的分片仍由目标内容校验。
            for content, key in zip(CHUNKS, hashes, strict=True):
                if key in recovered:
                    post(part_url + "chunk", headers={**new_sender, "X-BoxTeam-Upload-Hash": key}, content=content)
            staging = context.workspace_root / ".boxteam/navigation/workspace-up2k" / operation / "parts"
            stage, = staging.glob("*/payload")
            before = stage.stat()
            assert hashlib.sha256(stage.read_bytes()).digest() == hashlib.sha256(b"".join(CHUNKS)).digest()
            assert post(operation_url + "/complete", headers=new_sender)["state"] == "queued"
            receipt = terminal(operation_url)
            if conflict:
                assert receipt["state"] == "rejected" and receipt["effect"] == "none"
                assert target_path.read_bytes() == b"external owner"
            else:
                assert receipt["state"] == "committed" and len(receipt["snapshots"]) == 1
                after = target_path.stat()
                assert (before.st_dev, before.st_ino) == (after.st_dev, after.st_ino)
                assert hashlib.sha256(target_path.read_bytes()).digest() == hashlib.sha256(b"".join(CHUNKS)).digest()
            observations.append({"signal": stopped_by.name, "missing": recovered, "receipt": receipt,
                                 "published_sha256": hashlib.sha256(target_path.read_bytes()).hexdigest()})

        # 上游宣称分片已齐之后，磁盘上的等长损坏仍须在任何可见发布之前被发现。
        listing = client.get("/api/v1/workspace/files").raise_for_status().json()["data"]
        operation = "op_" + uuid4().hex
        operation_url = f"{TRANSFER}/{operation}"
        part_url = operation_url + "/parts/0/"
        raw = b"verified payload"
        expected = wire_chunk_hash(raw)
        upload = {"client_id": uuid4().hex, "files": [{"path": "corruption.bin", "size": len(raw), "hashes": [expected]}]}
        intent = {"client_operation_id": operation, "client_sequence": 1, "directory_key": listing["directory_key"],
                  "expected_directory_revision": listing["directory_revision"]}
        post(TRANSFER, json={**upload, "intent": intent})
        sender = {"X-BoxTeam-Upload-Sender": post(operation_url + "/claim", json=upload)["sender"]}
        assert post(part_url + "handshake", headers=sender)["missing"] == [expected]
        post(part_url + "chunk", headers={**sender, "X-BoxTeam-Upload-Hash": expected}, content=raw)
        staging = context.workspace_root / ".boxteam/navigation/workspace-up2k" / operation / "parts"
        staged, = staging.glob("*/payload")
        staged.write_bytes(b"!" + raw[1:])
        rejected = client.post(operation_url + "/complete", headers=sender)
        assert rejected.status_code == 409
        assert not (context.workspace_root / "corruption.bin").exists()
        assert client.get(operation_url).raise_for_status().json()["data"]["state"] == "paused"
        sender = {"X-BoxTeam-Upload-Sender": post(operation_url + "/claim", json={**upload, "resume": True})["sender"]}
        assert post(part_url + "handshake", headers=sender)["missing"] == [expected]
        post(part_url + "chunk", headers={**sender, "X-BoxTeam-Upload-Hash": expected}, content=raw)
        assert post(operation_url + "/complete", headers=sender)["state"] == "queued"
        recovered = terminal(operation_url)
        assert recovered["state"] == "committed" and (context.workspace_root / "corruption.bin").read_bytes() == raw
        observations.append({"corrupted_stage_rejected": True, "recovered_operation": operation})

        # 取消只撤销登记的未完成项，保留上一笔已发布文件和外部同名文件。
        listing = client.get("/api/v1/workspace/files").raise_for_status().json()["data"]
        operation = "op_" + uuid4().hex
        operation_url = f"{TRANSFER}/{operation}"
        part_url = operation_url + "/parts/0/"
        upload = {
            "client_id": uuid4().hex,
            "files": [{"path": "cancel.bin", "size": sum(map(len, CHUNKS)), "hashes": hashes}],
        }
        intent = {"client_operation_id": operation, "client_sequence": 1,
                  "directory_key": listing["directory_key"],
                  "expected_directory_revision": listing["directory_revision"]}
        post(TRANSFER, json={**upload, "intent": intent})
        sender = {"X-BoxTeam-Upload-Sender": post(operation_url + "/claim", json=upload)["sender"]}
        post(part_url + "handshake", headers=sender)
        post(part_url + "chunk", headers={**sender, "X-BoxTeam-Upload-Hash": hashes[0]}, content=CHUNKS[0])
        stage_root = context.workspace_root / ".boxteam/navigation/workspace-up2k" / operation
        assert list(stage_root.glob("parts/*/.payload.PARTIAL"))
        outside = context.workspace_root / "cancel.bin"
        outside.write_bytes(b"external owner")
        assert post(operation_url + "/cancel")["state"] == "cancelled"
        assert not stage_root.exists()
        assert outside.read_bytes() == b"external owner"
        assert client.post(part_url + "handshake", headers=sender).status_code == 409
        observations.append({"cancel": "confirmed", "external_target": outside.read_text()})

        # 发布冲突后按原 ID 一次重试一个条目。先成功的文件不能因后续重试被重写。
        folder = context.workspace_root / "retry"
        folder.mkdir()
        listing = client.get("/api/v1/workspace/files", params={"path": folder.name}).raise_for_status().json()["data"]
        names = ("keep.txt", "retry.txt")
        originals = (b"original first", b"original second")
        files = [{"path": name, "size": len(raw), "hashes": [wire_chunk_hash(raw)]}
                 for name, raw in zip(names, originals, strict=True)]
        upload = {"client_id": uuid4().hex, "files": files}
        operation = "op_" + uuid4().hex
        url = f"{TRANSFER}/{operation}"
        intent = {"client_operation_id": operation, "client_sequence": 1, "directory_key": listing["directory_key"],
                  "expected_directory_revision": listing["directory_revision"]}
        post(TRANSFER, params={"path": folder.name}, json={**upload, "intent": intent})
        sender = {"X-BoxTeam-Upload-Sender": post(url + "/claim", json=upload)["sender"]}
        assert post(url + "/pause")["state"] == "receiving"
        assert client.get(url + "/details").raise_for_status().json()["data"]["pause_requested"] is True
        assert client.post(url + "/claim", json={**upload, "resume": True}).status_code == 409
        assert client.post(url + "/parts/0/handshake", headers=sender).status_code == 409
        assert post(url + "/source-stopped", headers=sender)["state"] == "paused"
        sender = {"X-BoxTeam-Upload-Sender": post(url + "/claim", json={**upload, "resume": True})["sender"]}

        def send_part(index, descriptor, contents, owner):
            part = f"{url}/parts/{index}/"
            pending = post(part + "handshake", headers=owner)["missing"]
            assert pending == descriptor["hashes"]
            post(part + "chunk", headers={**owner, "X-BoxTeam-Upload-Hash": pending[0]}, content=contents)

        for index, (descriptor, contents) in enumerate(zip(files, originals, strict=True)):
            send_part(index, descriptor, contents, sender)
        obstruction = folder / names[1]
        obstruction.write_bytes(b"external owner")
        post(url + "/complete", headers=sender)
        rejected = terminal(url)
        assert rejected["state"] == "rejected" and rejected["effect"] == "none"
        assert obstruction.read_bytes() == b"external owner"
        obstruction.unlink()
        stage_root = context.workspace_root / ".boxteam/navigation/workspace-up2k" / operation

        for index, (descriptor, contents) in enumerate(zip(files, originals, strict=True)):
            limit = time.monotonic() + 5
            while stage_root.exists():
                assert time.monotonic() < limit, "原失败尝试暂存未清理"
                time.sleep(0.02)
            path = rejected["items"][index]["path"]
            raw_claim = {**upload, "resume": True, "files": [descriptor], "retry_path": path}
            sender = {"X-BoxTeam-Upload-Sender": post(url + "/claim", json=raw_claim)["sender"]}
            send_part(0, descriptor, contents, sender)
            post(url + "/complete", headers=sender)
            settled = terminal(url)
            assert settled["operation_id"] == operation
            assert post(url + "/complete", headers=sender) == settled
            assert (folder / names[index]).read_bytes() == contents
            if index == 0:
                assert (settled["state"], settled["effect"]) == ("rejected", "partial")
                first_inode = (folder / names[0]).stat().st_ino
            else:
                assert (settled["state"], settled["effect"]) == ("committed", "complete")
                assert (folder / names[0]).stat().st_ino == first_inode
                assert [item["state"] for item in settled["items"]] == ["published", "published"]
        observations.append({"source_pause_ack": True, "retry_operation_id": operation, "terminal": settled})

    (context.artifacts_dir / "integrity.json").write_text(json.dumps(observations, ensure_ascii=False), encoding="utf-8")
