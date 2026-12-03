import { t } from '../../../shared/core/i18n/index.js';
import { Disposable, MutableDisposable, toDisposable } from '../../upstream/src/vs/base/common/lifecycle.js';
import { Color } from '../../upstream/src/vs/base/common/color.js';
import { IWorkbenchThemeService, type IColorMap } from '../../upstream/src/vs/workbench/services/themes/common/workbenchThemeService.js';
import { IWorkbenchLayoutService } from '../../upstream/src/vs/workbench/services/layout/browser/layoutService.js';
import { INotificationService } from '../../upstream/src/vs/platform/notification/common/notification.js';
import { ILogService } from '../../upstream/src/vs/platform/log/common/log.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../upstream/src/vs/workbench/common/contributions.js';
import { TITLE_BAR_ACTIVE_FOREGROUND, TITLE_BAR_INACTIVE_FOREGROUND } from '../../upstream/src/vs/workbench/common/theme.js';
import { resolvePluginTheme, pluginThemeAssetUrl } from '../extensions/packages/pluginThemes.js';
import { watchPluginInventory } from '../../../web/src/api/pluginInventory.js';
import type { PluginInventoryResultDTO } from '../../../web/src/types/protocol_generated/boxteam/gateway/v2/service_plugin.js';
import { workspaceContext } from '../workspace/workspaceContext.js';
import { onGatewayTokenInvalidated } from '../../../web/src/api/http.js';
import { createAppearanceAssetReader, prepareAppearanceAssets, type AppearanceAssetInputs, type PreparedAppearanceAssets, type PreparedAppearanceImages } from '../../../web/src/theme/appearanceAssets.js';
import { errorMessage } from '../../../web/src/utils/errorMessage.js';
import { failureSummary } from '../../../shared/core/failurePresentation.js';
import { publishResourceAppearance } from '../../../web/src/hooks/workspace/useResourceAppearance.js';
import { isHighContrast } from '../../upstream/src/vs/platform/theme/common/theme.js';
import { IConfigurationService } from '../../upstream/src/vs/platform/configuration/common/configuration.js';
import { readAppearanceSettings, mergeAppearanceSurfaces, resolveSurfaceMaterial, type AppearanceSettings } from '../../../web/src/theme/appearance.js';
import { mergeButtonTextures, onAppearanceAssetChanged } from '../../../web/src/theme/buttonTextures.js';
import { APPEARANCE_SETTING, DEFAULT_BACKGROUND, applyBackground } from '../../../web/src/theme/theme.js';
import './pluginTheme.css';
import './productTheme.css';
import { resolveColorOverlay } from './colors.js';
import { readWorkbenchBackground } from './appearanceConfiguration.js';
import { getTerminalTheme } from './terminalColors.js';

declare global {
  interface Window {
    boxteamWindowControls?: { setSymbolColors(active: string, inactive: string): void };
  }
}

type ResolvedTheme = ReturnType<typeof resolvePluginTheme>;
interface AppearanceProjection {
  active: boolean;
  background: ReturnType<typeof readWorkbenchBackground>;
  colors: IColorMap;
  styles: Map<string, string>;
  classes: Set<string>;
}

/** 联合准备图片和控件材质，向本工作台的所有渲染根发布同一次外观。 */
class AppearanceContribution extends Disposable {
  private load?: AbortController;
  private readonly inventoryWatch = this._register(new MutableDisposable());
  private readonly overlay = this._register(new MutableDisposable());
  private readonly forcedColors = matchMedia('(forced-colors: active)');
  private inventory?: PluginInventoryResultDTO;
  private images: PreparedAppearanceImages = new Map();
  private readonly unavailableImages = new Set<string>();
  private projection?: AppearanceProjection;
  private colorKey = '';
  private accessible = false;
  private gatewayId: string | null = null;
  constructor(
    @IConfigurationService private readonly configuration: IConfigurationService,
    @IWorkbenchLayoutService private readonly layout: IWorkbenchLayoutService,
    @INotificationService private readonly notifications: INotificationService,
    @ILogService private readonly log: ILogService,
    @IWorkbenchThemeService private readonly themes: IWorkbenchThemeService,
  ) {
    super();
    this._register(this.configuration.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(APPEARANCE_SETTING)) this.apply();
    }));
    this._register(this.layout.onDidAddContainer(({ container }) => {
      this.paint(container);
      publishResourceAppearance(container.ownerDocument, getTerminalTheme(this.themes.getColorTheme()));
      this.publishWindowControls(container);
    }));
    this._register(this.themes.onDidColorThemeChange(() => {
      const theme = this.themes.getColorTheme();
      const accessible = this.forcedColors.matches || isHighContrast(theme.type);
      const changed = this.accessible !== accessible;
      this.accessible = accessible;
      for (const container of this.layout.containers) {
        if (changed) this.paint(container);
        this.publishWindowControls(container);
      }
      // 扩展窗口在 MutationObserver 中同步宿主样式，随后从所属文档读取有效外观。
      queueMicrotask(() => {
        const terminal = getTerminalTheme(this.themes.getColorTheme());
        for (const container of this.layout.containers) publishResourceAppearance(container.ownerDocument, terminal);
      });
    }));
    const forcedColorsChanged = () => {
      this.applyColors();
      for (const container of this.layout.containers) this.publishWindowControls(container);
    };
    this.forcedColors.addEventListener('change', forcedColorsChanged);
    this._register(toDisposable(() => this.forcedColors.removeEventListener('change', forcedColorsChanged)));
    this.accessible = this.forcedColors.matches || isHighContrast(this.themes.getColorTheme().type);
    publishResourceAppearance(this.layout.mainContainer.ownerDocument, getTerminalTheme(this.themes.getColorTheme()));
    this.publishWindowControls(this.layout.mainContainer);
    this._register(toDisposable(workspaceContext.subscribe(() => {
      const gatewayId = workspaceContext.getSnapshot().gatewayId;
      if (this.gatewayId !== gatewayId) {
        this.gatewayId = gatewayId;
        this.clearGatewayAssets();
        this.unavailableImages.clear();
        this.apply();
      }
    })));
    this.gatewayId = workspaceContext.getSnapshot().gatewayId;
    this._register(toDisposable(onGatewayTokenInvalidated(0, () => {
      this.clearGatewayAssets(); this.apply();
    })));
    this._register(toDisposable(onAppearanceAssetChanged(({ gatewayId, assetId, available }) => {
      if (gatewayId !== this.gatewayId) return;
      const url = this.userAssetUrl(assetId);
      if (available) {
        if (!this.unavailableImages.delete(url)) return;
      } else {
        this.unavailableImages.add(url);
      }
      this.apply();
    })));
    this.apply();
  }
  private userAssetUrl(assetId: string): string {
    return new URL('/api/gateway/ui-assets/' + encodeURIComponent(assetId), this.layout.mainContainer.ownerDocument.baseURI).href;
  }
  private clearGatewayAssets(): void {
    this.inventoryWatch.clear();
    this.inventory = undefined;
    const origin = this.layout.mainContainer.ownerDocument.location.origin;
    this.images = new Map([...this.images].filter(([key]) => {
      const url = new URL(key.startsWith('texture:') ? key.slice('texture:'.length) : key);
      return url.origin !== origin || !/^\/api\/gateway\/(?:ui-assets|theme-packages)\//.test(url.pathname);
    }));
  }
  private apply(): void {
    this.load?.abort();
    const load = this.load = new AbortController();
    void this.applyCurrent(load.signal).catch(cause => {
      if (load.signal.aborted) return;
      this.projection = undefined;
      this.images = new Map();
      for (const container of this.layout.containers) this.paint(container);
      this.applyColors();
      this.notifications.error(cause instanceof Error ? cause : errorMessage(cause));
    });
  }
  private observeInventory(gatewayId: string): void {
    if (this.inventoryWatch.value) return;
    const controller = new AbortController();
    this.inventoryWatch.value = toDisposable(() => controller.abort());
    void watchPluginInventory({ gateway_id: gatewayId }, controller.signal, inventory => {
      if (controller.signal.aborted) return;
      const previous = this.inventory?.packages;
      this.inventory = inventory;
      if (previous?.length === inventory.packages.length
        && previous.every((entry, index) => entry.digest === inventory.packages[index].digest)) return;
      this.apply();
    }).catch(error => {
      if (controller.signal.aborted) return;
      this.inventory = undefined;
      this.notifications.error(error instanceof Error ? error : errorMessage(error));
      this.apply();
    });
  }
  private inputs(settings: AppearanceSettings, resolved: ResolvedTheme | null): AppearanceAssetInputs {
    const theme = resolved?.theme;
    const assetUrl = (kind: 'background' | 'ornament' | 'texture', path?: string) => {
      if (!resolved) throw new Error('主题图片缺少已安装主题身份');
      return pluginThemeAssetUrl(resolved.selection, resolved.version, kind, path);
    };
    const background = readWorkbenchBackground({
      ...DEFAULT_BACKGROUND,
      ...(theme?.background ? { image: assetUrl('background'),
        position: theme.background.position ?? DEFAULT_BACKGROUND.position,
        size: theme.background.size ?? DEFAULT_BACKGROUND.size,
        overlay: theme.background.overlay ?? DEFAULT_BACKGROUND.overlay } : {}),
      ...settings.overrides.background,
    });
    const packageOrnament = theme?.surfaces.composer?.ornament;
    const userOrnament = settings.overrides.surfaces?.composer?.ornament;
    const ornaments = userOrnament ?? (packageOrnament && Object.fromEntries(Object.keys(packageOrnament).map(role => [role, assetUrl('ornament', role)])));
    const textures = new Map([...mergeButtonTextures(theme?.controls?.button, settings.overrides.controls?.button)]
      .map(([key, texture]) => {
        if (!texture) return [key, null] as const;
        const asset = texture.asset;
        return [key, { slice: texture.slice, field: texture.field, packageAsset: asset.kind === 'package',
          url: asset.kind === 'package' ? assetUrl('texture', asset.path) : this.userAssetUrl(asset.assetId),
          error: asset.kind === 'user' && asset.gatewayId !== this.gatewayId ? t('appearance.themeGatewayChanged') : undefined,
        }] as const;
      }));
    return { background, ornaments, packageOrnaments: userOrnament === undefined && Boolean(packageOrnament), textures };
  }
  private async applyCurrent(signal: AbortSignal): Promise<void> {
    const settings = readAppearanceSettings(this.configuration.getValue(APPEARANCE_SETTING));
    const selection = settings.theme;
    let resolved: ResolvedTheme | null = null;
    const warnings = new Set<string>();
    if (selection && selection.gateway_id === this.gatewayId) {
      this.observeInventory(selection.gateway_id);
      if (this.inventory) {
        try { resolved = resolvePluginTheme(selection, this.inventory); }
        catch (error) { warnings.add(errorMessage(error)); }
      }
    } else {
      this.inventoryWatch.clear(); this.inventory = undefined;
      if (selection && this.gatewayId) warnings.add(t('appearance.themeGatewayChanged'));
    }
    const readImage = createAppearanceAssetReader(this.images, this.unavailableImages, signal);
    const input = this.inputs(settings, resolved);
    // 只有仍要读取用户素材时，才先撤掉旧主题并保留已准备的用户外观。
    if (!resolved && this.projection?.active && (
      (input.background.image && !this.images.has(input.background.image))
      || Object.values(input.ornaments ?? {}).some(url => !this.images.has(url))
      || [...input.textures.values()].some(asset => asset && !asset.error && !this.images.has(`texture:${asset.url}`)))) {
      const cached = await prepareAppearanceAssets(input, readImage, true);
      signal.throwIfAborted();
      this.publish(settings, null, cached);
    }
    let assets = await prepareAppearanceAssets(input, readImage);
    signal.throwIfAborted();
    for (const warning of assets.warnings) warnings.add(warning);
    if (resolved && assets.withdrawTheme) {
      resolved = null;
      assets = await prepareAppearanceAssets(this.inputs(settings, null), readImage);
      signal.throwIfAborted();
      for (const warning of assets.warnings) warnings.add(warning);
    }
    this.images = assets.images;
    this.publish(settings, resolved, assets);
    for (const warning of warnings) {
      this.log.warn(warning);
      this.notifications.warn(failureSummary(warning));
    }
  }
  private publish(settings: AppearanceSettings, resolved: ResolvedTheme | null, assets: PreparedAppearanceAssets): void {
    const theme = resolved?.theme;
    const colors: IColorMap = {};
    for (const [id, value] of Object.entries({ ...theme?.colors, ...settings.overrides.colors })) colors[id] = Color.fromHex(value);
    const styles = new Map<string, string>();
    const classes = new Set<string>();
    for (const [role, surface] of Object.entries(mergeAppearanceSurfaces(theme?.surfaces, settings.overrides.surfaces))) {
      for (const [key, css] of Object.entries(resolveSurfaceMaterial(surface ?? {}))) {
        styles.set(`--boxteam-theme-${role}-${key.replaceAll('_', '-')}`, css);
        classes.add(`boxteam-theme-${role}-${key}`);
      }
    }
    if (Object.keys(assets.ornament).length) classes.add('boxteam-theme-composer-ornament');
    for (const [key, value] of Object.entries(assets.ornament)) styles.set(`--boxteam-theme-composer-ornament-${key}`, value);
    for (const [slot, value] of assets.textures) styles.set(`--boxteam-theme-button-texture-${slot.replaceAll(/[._]/g, '-')}`, value);
    this.projection = { active: Boolean(theme || Object.keys(settings.overrides).length), background: assets.background, colors, styles, classes };
    for (const container of this.layout.containers) this.paint(container);
    this.applyColors();
  }
  private applyColors(): void {
    const colors = this.projection?.colors ?? {};
    const key = JSON.stringify([this.forcedColors.matches, colors]);
    if (key !== this.colorKey) {
      this.colorKey = key;
      this.overlay.clear();
      if (!this.forcedColors.matches) {
        this.overlay.value = this.themes.registerColorThemeOverlay(base => resolveColorOverlay(base, colors));
      }
    }
    const accessible = this.forcedColors.matches || isHighContrast(this.themes.getColorTheme().type);
    if (this.accessible !== accessible) {
      this.accessible = accessible;
      for (const container of this.layout.containers) this.paint(container);
    }
  }
  private publishWindowControls(container: HTMLElement): void {
    const document = container.ownerDocument;
    const window = document.defaultView;
    if (!window?.boxteamWindowControls) return;
    const theme = this.themes.getColorTheme();
    let active = theme.getColor(TITLE_BAR_ACTIVE_FOREGROUND) ?? Color.white;
    let inactive = theme.getColor(TITLE_BAR_INACTIVE_FOREGROUND) ?? active;
    if (this.forcedColors.matches) {
      // 解析当前系统的正文色，保留 Windows 自定义的高对比配色。
      const probe = document.createElement('span');
      probe.style.cssText = 'display:none; color:CanvasText; forced-color-adjust:none';
      container.append(probe);
      active = inactive = Color.Format.CSS.parse(window.getComputedStyle(probe).color) ?? active;
      probe.remove();
    }
    window.boxteamWindowControls.setSymbolColors(Color.Format.CSS.formatHexA(active), Color.Format.CSS.formatHexA(inactive));
  }
  private paint(container: HTMLElement): void {
    for (const name of [...container.classList]) {
      if (name.startsWith('boxteam-theme-')) container.classList.remove(name);
    }
    for (const key of Array.from(container.style)) {
      if (key.startsWith('--boxteam-theme-')) container.style.removeProperty(key);
    }
    for (const material of container.querySelectorAll(':scope > .boxteam-theme-corner-material')) material.remove();
    const appearance = this.accessible ? undefined : this.projection;
    const active = appearance?.active;
    container.classList.toggle('boxteam-plugin-theme', Boolean(active));
    container.classList.toggle('boxteam-accessible-colors', this.accessible);
    applyBackground(appearance?.background ?? DEFAULT_BACKGROUND, container);
    if (!active) {
      container.style.removeProperty('--bt-surface-background-images');
      return;
    }
    container.style.setProperty('--bt-surface-background-images', 'none');
    if (appearance.background.image) container.classList.add('boxteam-theme-background');
    for (const name of appearance.classes) container.classList.add(name);
    for (const [key, value] of appearance.styles) container.style.setProperty(key, value);
    if (appearance.classes.has('boxteam-theme-sidebar-mask')) {
      for (const region of ['primary', 'auxiliary']) {
        const layer = container.ownerDocument.createElement('div');
        layer.className = `boxteam-theme-corner-material ${region}`;
        layer.setAttribute('aria-hidden', 'true');
        container.append(layer);
      }
    }
  }
  override dispose(): void {
    this.load?.abort();
    this.projection = undefined;
    for (const container of this.layout.containers) this.paint(container);
    super.dispose();
  }
}
registerWorkbenchContribution2('boxteam.appearance', AppearanceContribution, WorkbenchPhase.BlockRestore);
