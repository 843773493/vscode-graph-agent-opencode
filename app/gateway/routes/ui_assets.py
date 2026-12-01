"""Gateway Web UI 图片资源路由。"""

from __future__ import annotations

import mimetypes
from typing import Annotated

from boxteam_plugin_sdk.http import get_request_id
from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Request,
    UploadFile,
)
from fastapi.responses import FileResponse

from app.gateway.auth import (
    GatewayAuthContext,
    verify_gateway_content_access,
    verify_gateway_token,
)
from app.gateway.routes._shared import (
    _gateway_root,
)
from app.gateway.theme import (
    MAX_UI_ASSET_BYTES,
    delete_ui_asset,
    import_ui_asset,
    list_ui_assets,
    resolve_ui_asset,
)
from app.schemas.gateway.ui_settings import (
    GatewayUIAssetDTO,
    GatewayUIAssetListDTO,
)
from app.schemas.internal_v2.common import APIResponse

router = APIRouter()


@router.get("/api/gateway/theme-packages/{gateway_id}/{package_id}/{version}/{plugin_id}/{theme_id}/background",
            response_class=FileResponse)
@router.get("/api/gateway/theme-packages/{gateway_id}/{package_id}/{version}/{plugin_id}/{theme_id}/ornament/{asset}",
            response_class=FileResponse)
@router.get("/api/gateway/theme-packages/{gateway_id}/{package_id}/{version}/{plugin_id}/{theme_id}/texture/{texture_path:path}",
            response_class=FileResponse)
async def get_plugin_theme_image(
    gateway_id: str, package_id: str, version: str, plugin_id: str, theme_id: str,
    request: Request, auth: Annotated[GatewayAuthContext, Depends(verify_gateway_content_access)],
    asset: str = "background",
    texture_path: str | None = None,
):
    if auth.kind != "local":
        raise HTTPException(403, "插件主题图片只允许入口 Gateway 本机凭据访问")
    owner = request.app.state.service_plugins
    if gateway_id != owner.gateway_id:
        raise HTTPException(409, "主题图片不属于当前 Gateway")
    try:
        package = owner.packages.get(package_id, version)
        theme = next((theme for plugin in package.manifest.plugins if plugin.id == plugin_id
                      for theme in plugin.contributes.themes if theme.id == theme_id), None)
        if theme is None:
            raise HTTPException(404, "已安装包中不存在该主题")
        if texture_path is not None:
            image = next((texture.path for _, texture in theme.button_textures() if texture.path == texture_path), None)
        elif asset == "background":
            image = theme.background.image if theme.background else None
        else:
            composer = theme.surfaces.get("composer")
            image = composer.ornament.get(asset) if composer else None
        if image is None:
            raise HTTPException(404, "已安装主题中不存在该图片")
        path = package.root / image
        if not path.is_file():
            raise HTTPException(409, "已安装主题图片文件缺失")
    except FileNotFoundError as error:
        raise HTTPException(404, str(error)) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    return FileResponse(path, media_type=mimetypes.guess_type(path.name)[0],
                        headers={"Cache-Control": "private, max-age=31536000, immutable", "Vary": "Cookie"})


@router.get("/api/gateway/ui-assets", response_model=APIResponse[GatewayUIAssetListDTO])
async def get_gateway_ui_assets(
    _: str = Depends(verify_gateway_token),
    request_id: str = Depends(get_request_id),
):
    try:
        assets = list_ui_assets(_gateway_root())
    except (OSError, TypeError, ValueError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return APIResponse(
        data=GatewayUIAssetListDTO(items=assets),
        request_id=request_id,
    )


@router.post("/api/gateway/ui-assets", response_model=APIResponse[GatewayUIAssetDTO])
async def upload_gateway_ui_asset(
    file: Annotated[UploadFile, File()],
    _: str = Depends(verify_gateway_token),
    request_id: str = Depends(get_request_id),
):
    content = await file.read(MAX_UI_ASSET_BYTES + 1)
    try:
        asset = import_ui_asset(
            content,
            original_filename=file.filename or "background",
            gateway_root=_gateway_root(),
            declared_content_type=file.content_type,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except OSError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return APIResponse(data=asset, request_id=request_id)


@router.get("/api/gateway/ui-assets/{asset_id}", response_class=FileResponse)
async def get_gateway_ui_asset(
    asset_id: str,
    auth: Annotated[GatewayAuthContext, Depends(verify_gateway_content_access)],
):
    if auth.kind != "local":
        raise HTTPException(status_code=403, detail="Gateway 主题图片只允许本机凭据访问")
    try:
        path, asset = resolve_ui_asset(
            asset_id,
            gateway_root=_gateway_root(),
        )
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except (FileNotFoundError, ValueError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return FileResponse(
        path,
        media_type=asset.content_type,
        filename=asset.original_filename,
        headers={
            "ETag": f'"{asset.sha256}"',
            "Cache-Control": "private, max-age=31536000, immutable",
            "Vary": "Cookie",
        },
        content_disposition_type="inline",
    )


@router.delete(
    "/api/gateway/ui-assets/{asset_id}",
    response_model=APIResponse[GatewayUIAssetListDTO],
)
async def remove_gateway_ui_asset(
    asset_id: str,
    _: str = Depends(verify_gateway_token),
    request_id: str = Depends(get_request_id),
):
    theme_asset_root = _gateway_root()
    try:
        delete_ui_asset(asset_id, gateway_root=theme_asset_root)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return APIResponse(
        data=GatewayUIAssetListDTO(items=list_ui_assets(theme_asset_root)),
        request_id=request_id,
    )
