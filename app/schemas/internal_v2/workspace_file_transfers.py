"""普通文件的固定 up2k 接收清单与送达确认。"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.core.resource_uri import parse_resource_uri
from app.schemas.canonical_params import CanonicalGatewayId
from app.schemas.internal_v2.workspace_file_operations import (
    WorkspaceFileMutationIntentDTO,
)

COPY_PARTY_URL_HEADER = "x-boxteam-internal-upload-url"
COPY_PARTY_PASSWORD_HEADER = "x-boxteam-internal-upload-password"
UPLOAD_PUBLICATION_AUTH_PATH = "/api/gateway/files/authorize-publication"
# 分片经 SSH 发送及全文件核实可能超过普通 API 等待期限。
UPLOAD_LONG_REQUEST_SECONDS = 300.0
UploadHash = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{44}$")]
TransferClient = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{16,80}$")]
UploadPath = Annotated[str, StringConstraints(max_length=4096)]
SourceVersion = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


def upload_chunk_size(size: int) -> int:
    # Copyparty 1.20.28 up2k_chunksize，传输入口与浏览器使用同一个上限。
    chunk, step = 1024 * 1024, 512 * 1024
    while True:
        for multiplier in (1, 2):
            count = (size + chunk - 1) // chunk
            if count <= 256 or (chunk >= 32 * 1024 * 1024 and count <= 4096):
                return chunk
            chunk += step
            step *= multiplier


class WorkspaceUploadFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: UploadPath
    size: int = Field(ge=0, le=2**40)
    hashes: list[UploadHash] = Field(max_length=4096)

    @model_validator(mode="after")
    def check_chunk_count(self):
        size = upload_chunk_size(self.size)
        if len(self.hashes) != (self.size + size - 1) // size:
            raise ValueError("分片清单与文件长度不符")
        return self


class WorkspaceUploadStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent: WorkspaceFileMutationIntentDTO
    client_id: TransferClient
    files: list[WorkspaceUploadFile] = Field(max_length=100)
    empty_directories: list[UploadPath] = Field(default_factory=list, max_length=100)
    server_source: str | None = None
    source_version: SourceVersion | None = None

    @model_validator(mode="after")
    def check_entry_count(self):
        if not 1 <= len(self.files) + len(self.empty_directories) <= 100:
            raise ValueError("传输应包含 1 至 100 个文件或空目录")
        if self.server_source is not None:
            server_file_source(self.server_source)
        if (self.server_source is None) != (self.source_version is None):
            raise ValueError("服务器源及其版本必须同时登记")
        return self


class WorkspaceUploadClaim(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: TransferClient
    files: list[WorkspaceUploadFile] = Field(max_length=100)
    resume: bool = False
    retry_path: str | None = None


def server_file_source(uri: str):
    source = parse_resource_uri(uri)
    if source.kind != "files" or source.scope != "workspace" or source.gateway_authority is None:
        raise ValueError("服务器源必须使用带 Gateway 身份的普通工作区文件 URI")
    if len(source.tail_segments) < 2:
        raise ValueError("服务器源必须指向工作区内的文件或目录")
    return source


class WorkspaceServerTransferStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent: WorkspaceFileMutationIntentDTO
    client_id: TransferClient
    source_uri: str
    target_gateway: CanonicalGatewayId
    resume: bool = False
    retry_path: str | None = None

    @model_validator(mode="after")
    def check_source(self):
        server_file_source(self.source_uri)
        return self


class WorkspaceServerCopy(WorkspaceServerTransferStart):
    native_source: str
    source_version: SourceVersion
