import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { transformNlsCalls } from './nlsTransform.mjs';
import { searchEditorSourcePaths, transformSearchEditor } from './searchEditorTransform.mjs';
import { searchModelSourcePaths, transformSearchModel } from './searchModelTransform.mjs';
import { findSourcePaths, transformFind } from './findTransform.mjs';
import { outlineSourcePaths, transformOutline } from './outlineTransform.mjs';
import { fileDialogSourcePaths, transformFileDialog } from './fileDialogTransform.mjs';
import { mcpSourcePaths, transformMcp } from './mcpTransform.mjs';
import { extensionBrowserSourcePaths, transformExtensionBrowser } from './extensions/extensionBrowserTransform.mjs';
import { extensionManagementSourcePaths, transformExtensionManagement, pruneUnusedImportsAndConstants } from './extensions/extensionManagementTransform.mjs';
import { extensionDocumentSourcePaths, transformExtensionDocuments } from './extensions/extensionDocumentTransform.mjs';
import { extensionTabsSourcePaths, transformExtensionTabs } from './extensions/extensionTabsTransform.mjs';
import { extensionLanguageFeaturesSourcePaths, transformExtensionLanguageFeatures } from './extensions/extensionLanguageFeaturesTransform.mjs';
import { extensionWorkspaceSymbolsSourcePaths, transformExtensionWorkspaceSymbols } from './extensions/extensionWorkspaceSymbolsTransform.mjs';
import { extensionFileEventsSourcePaths, transformExtensionFileEvents } from './extensions/extensionFileEventsTransform.mjs';
import { testingExtensionSourcePaths, transformTestingExtensions } from './testingExtensionTransform.mjs';
import { onboardingKeymapSourcePaths, transformOnboardingKeymaps } from './onboardingKeymapTransform.mjs';
import { chatExtensionCompletionSourcePaths, transformChatExtensionCompletion } from './chatExtensionCompletionTransform.mjs';
import { settingsEditorScopeSourcePaths, transformSettingsEditorScope } from './settingsEditorScopeTransform.mjs';
import { settingsEditorSourcePaths, transformSettingsEditor } from './settingsEditorTransform.mjs';
import { settingsTreeScopeSourcePaths, transformSettingsTreeScope } from './settingsTreeScopeTransform.mjs';
import { pluginDebugSourcePaths, transformPluginDebug } from './pluginDebugTransform.mjs';
import { pluginCommandSourcePaths, transformPluginCommands } from './pluginCommandTransform.mjs';
import { legacyCustomizationPluginSourcePaths, transformLegacyCustomizationPlugins } from './legacyCustomizationPluginTransform.mjs';
import { harnessWelcomeSourcePaths, transformHarnessWelcome } from './harnessWelcomeTransform.mjs';
import { editorGroupSourcePaths, transformEditorGroups } from './editorGroupTransform.mjs';

export const pinnedUpstreamCommit = 'fc8954c90fe6dea1f4c411dd73fdfe5f1913b5ca';
export const transformedSourcePaths = [...new Set([
  'src/vs/platform/actionWidget/browser/actionList.ts',
  'src/vs/workbench/services/notification/common/notificationService.ts',
  'src/vs/platform/files/common/files.ts',
  'src/vs/platform/files/common/fileService.ts',
  'src/vs/workbench/contrib/files/browser/editors/textFileSaveErrorHandler.ts',
  'src/vs/workbench/services/themes/browser/workbenchThemeService.ts',
  'src/vs/workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.ts',
  'src/vs/workbench/services/themes/common/colorThemeData.ts',
  'src/vs/workbench/contrib/themes/browser/themes.contribution.ts',
  'src/vs/workbench/browser/web.main.ts',
  'src/vs/workbench/browser/layout.ts',
  'src/vs/workbench/browser/quickaccess.ts',
  'src/vs/platform/quickinput/browser/quickAccess.ts',
  'src/vs/platform/quickinput/browser/pickerQuickAccess.ts',
  'src/vs/platform/quickinput/common/quickAccess.ts',
  'src/vs/platform/quickinput/common/quickInput.ts',
  'src/vs/platform/quickinput/browser/quickInputList.ts',
  'src/vs/platform/quickinput/browser/helpQuickAccess.ts',
  'src/vs/workbench/services/search/common/queryBuilder.ts',
  'src/vs/workbench/services/history/browser/historyService.ts',
  'src/vs/workbench/services/workingCopy/common/workingCopyHistoryTracker.ts',
  'src/vs/workbench/services/workingCopy/common/workingCopyBackupService.ts',
  'src/vs/workbench/services/workingCopy/common/workingCopyHistoryService.ts',
  'src/vs/workbench/contrib/localHistory/browser/localHistoryCommands.ts',
  'src/vs/workbench/contrib/localHistory/browser/localHistoryTimeline.ts',
  'src/vs/workbench/common/editor/textResourceEditorInput.ts',
  'src/vs/workbench/contrib/search/browser/search.contribution.ts',
  'src/vs/workbench/contrib/search/browser/searchQuickAccess.contribution.ts',
  'src/vs/workbench/contrib/search/browser/quickTextSearch/textSearchQuickAccess.ts',
  'src/vs/workbench/contrib/search/browser/searchTreeModel/searchModel.ts',
  'src/vs/workbench/contrib/search/browser/searchTreeModel/match.ts',
  'src/vs/workbench/contrib/search/browser/searchView.ts',
  'src/vs/workbench/contrib/output/browser/outputView.ts',
  'src/vs/workbench/contrib/output/common/outputChannelModel.ts',
  'src/vs/workbench/contrib/output/browser/output.contribution.ts',
  'src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts',
  'src/vs/workbench/contrib/remote/browser/remote.contribution.ts',
  'src/vs/workbench/contrib/preferences/browser/keyboardLayoutPicker.ts',
  'src/vs/workbench/contrib/chat/common/plugins/agentPluginServiceImpl.ts',
  'src/vs/workbench/contrib/chat/browser/chat.view.contribution.ts',
  'src/vs/workbench/contrib/chat/browser/chatSlashCommands.ts',
  'src/vs/workbench/contrib/chat/browser/actions/chatPluginActions.ts',
  'src/vs/workbench/browser/parts/views/viewPaneContainer.ts',
  'src/vs/workbench/browser/parts/compositePart.ts',
  'src/vs/workbench/browser/parts/panel/panelActions.ts',
  'src/vs/workbench/contrib/files/browser/editors/fileEditorInput.ts',
  'src/vs/workbench/services/textfile/common/textEditorService.ts',
  'src/vs/workbench/services/textfile/common/textFileEditorModel.ts',
  'src/vs/workbench/services/editor/browser/editorResolverService.ts',
  'src/vs/workbench/services/textmodelResolver/common/textModelResolverService.ts',
  'src/vs/editor/contrib/documentSymbols/browser/outlineModel.ts',
  'src/vs/workbench/services/extensionManagement/browser/webExtensionsScannerService.ts',
  'src/vs/workbench/browser/parts/editor/editorGroupView.ts',
  'src/vs/workbench/browser/parts/editor/editorPanes.ts',
  'src/vs/workbench/browser/parts/editor/editorWithViewState.ts',
  'src/vs/workbench/services/configuration/common/configurationCache.ts',
  'src/vs/workbench/services/configuration/browser/configuration.ts',
  'src/vs/platform/workspaces/common/workspaces.ts',
  'src/vs/workbench/contrib/mediaPreview/browser/imagePreviewEditor.ts',
  'src/vs/platform/languagePacks/browser/languagePacks.ts',
  'src/vs/nls.ts',
  'src/vs/workbench/contrib/localization/common/localizationsActions.ts',
  'src/vs/workbench/contrib/localization/browser/localization.contribution.ts',
  'src/vs/workbench/services/localization/browser/localeService.ts',
  'src/vs/workbench/services/host/browser/browserHostService.ts',
  'src/vs/platform/product/common/product.ts',
  'src/vs/workbench/browser/parts/dialogs/dialog.ts',
  'src/vs/workbench/contrib/webview/common/webview.ts',
  'src/vs/workbench/api/common/extHostWebview.ts',
  'src/vs/workbench/contrib/webview/browser/resourceLoading.ts',
  'src/vs/workbench/contrib/webview/browser/webviewService.ts',
  'src/vs/platform/webview/common/mimeTypes.ts',
  'extensions/markdown-language-features/src/preview/preview.ts',
  ...searchEditorSourcePaths,
  ...editorGroupSourcePaths,
  ...searchModelSourcePaths,
  ...findSourcePaths,
  ...outlineSourcePaths,
  ...fileDialogSourcePaths,
  ...mcpSourcePaths,
  ...extensionBrowserSourcePaths,
  ...extensionManagementSourcePaths,
  ...extensionDocumentSourcePaths,
  ...extensionTabsSourcePaths,
  ...extensionLanguageFeaturesSourcePaths,
  ...extensionWorkspaceSymbolsSourcePaths,
  ...pluginDebugSourcePaths,
  ...pluginCommandSourcePaths,
  ...extensionFileEventsSourcePaths,
  ...testingExtensionSourcePaths,
  ...onboardingKeymapSourcePaths,
  ...chatExtensionCompletionSourcePaths,
  ...legacyCustomizationPluginSourcePaths,
  ...harnessWelcomeSourcePaths,
  ...settingsEditorScopeSourcePaths,
  ...settingsEditorSourcePaths,
  ...settingsTreeScopeSourcePaths,
])];

function replaceOnce(source, marker, replacement) {
  if (source.split(marker).length !== 2) throw new Error(`上游转换锚点必须恰好一次：${marker}`);
  return source.replace(marker, () => replacement);
}

/** 构建与 Vite 共用上游源码定制，不改写固定子模块。 */
export function sourceTransform(root, productConfiguration, extensions, nlsMessages = new Map(), localizationAssets = {}) {
  if (productConfiguration.commit !== pinnedUpstreamCommit) throw new Error(`上游版本不匹配：要求 ${pinnedUpstreamCommit}`);
  const upstream = join(root, 'upstream');
  const product = {
    ...productConfiguration,
    // 官方 1.145.0 资源匹配当前 Webview v6 协议；保留原 UUID 子域隔离，替换上游陈旧的 v4 地址。
    webviewContentExternalBaseUrlTemplate: 'https://{{uuid}}.vscode-cdn.net/stable/a717861c07586a53d83b80d742cd3f59b20a6273/out/vs/workbench/contrib/webview/browser/pre/',
  };
  // 当前工作台不支持外部 VSIX 键位包，产品配置不再注入其 Gallery 标识。
  delete product.onboardingKeymaps;
  const replacements = {
    '/*BUILD->INSERT_PRODUCT_CONFIGURATION*/': JSON.stringify(product).slice(1, -1),
    '/*BUILD->INSERT_BUILTIN_EXTENSIONS*/': JSON.stringify(extensions).slice(1, -1),
  };
  return async function transformSource(path, source) {
    // 严格文本锚点使用统一行尾，不改写固定上游的检出原件。
    let contents = source.replace(/\r\n/g, '\n');
    for (const [marker, value] of Object.entries(replacements)) contents = contents.replace(marker, () => value);
    if (path === join(upstream, 'src/vs/workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.ts')) {
      // React DOM 从容器所属文档创建节点。沿用主窗口的构造域，插入时由浏览器将节点收归目标文档。
      contents = replaceOnce(contents, `auxiliaryWindow.document.createElement = function () {
			// Disallow \`createElement\` because it would create
			// HTML Elements in the "wrong" context and break
			// code that does "instanceof HTMLElement" etc.
			throw new Error('Not allowed to create elements in child window JavaScript context. Always use the main window so that "xyz instanceof HTMLElement" continues to work.');
		};`, 'auxiliaryWindow.document.createElement = mainWindow.document.createElement.bind(mainWindow.document);');
    }
    if (path === join(upstream, 'src/vs/platform/actionWidget/browser/actionList.ts')) {
      // 已位于列表正上方的搜索框无需搬动。重复插入会让浏览器丢失输入焦点。
      contents = replaceOnce(contents, 'if (listParent && this._filterContainer?.parentElement === listParent) {',
        'if (listParent && this._filterContainer?.parentElement === listParent && this._filterContainer.nextElementSibling !== this.domNode) {');
    }
    if (path === join(upstream, 'src/vs/workbench/services/notification/common/notificationService.ts')) {
      contents = `import { errorDiagnostic, errorSummary, isErrorReported } from ${JSON.stringify(resolve(root, '../web/src/utils/errorMessage.js'))};
import { copyTextToClipboard } from ${JSON.stringify(resolve(root, '../web/src/utils/clipboard.js'))};
import { t } from ${JSON.stringify(resolve(root, '../shared/core/i18n/index.js'))};
import { ILogService } from '../../../../platform/log/common/log.js';
` + contents;
      contents = replaceOnce(contents, '@IStorageService private readonly storageService: IStorageService',
        '@IStorageService private readonly storageService: IStorageService,\n\t\t@ILogService private readonly logService: ILogService');
      contents = replaceOnce(contents, 'this.model.addNotification({ severity: Severity.Error, message });',
        'this.notify({ severity: Severity.Error, message });');
      contents = replaceOnce(contents, 'notify(notification: INotification): INotificationHandle {\n\t\tconst toDispose = new DisposableStore();', `notify(notification: INotification): INotificationHandle {
if (isErrorReported(notification.message)) return new NoOpNotification();
const toDispose = new DisposableStore();
if (notification.severity === Severity.Error && (typeof notification.message === 'string' || notification.message instanceof Error)) {
  const original = notification.message;
  const diagnostic = errorDiagnostic(original);
  if (original instanceof Error) this.logService.error(diagnostic);
  const copy = toDispose.add(new Action('boxteam.notification.copyDiagnostic', t('shell.copyDiagnostic'), undefined, true, async () => {
    try { await copyTextToClipboard(diagnostic); }
    catch (error) { this.logService.error(errorDiagnostic(error)); this.warn(errorSummary(error)); }
  }));
  notification = { ...notification, message: errorSummary(original), actions: { ...notification.actions,
    secondary: [...(notification.actions?.secondary ?? []), copy] } };
}`);
    }
    if (path === join(upstream, 'src/vs/platform/files/common/files.ts')) {
      contents = replaceOnce(contents,
        'readonly options?: IReadFileOptions | IWriteFileOptions | ICreateFileOptions\n\t) {\n\t\tsuper(message);',
        'readonly options?: IReadFileOptions | IWriteFileOptions | ICreateFileOptions,\n\t\terrorOptions?: ErrorOptions\n\t) {\n\t\tsuper(message, errorOptions);');
    }
    if (path === join(upstream, 'src/vs/platform/files/common/fileService.ts')) {
      contents = replaceOnce(contents,
        'ensureFileSystemProviderError(error).toString()), toFileOperationResult(error), writeFileOptions);',
        'ensureFileSystemProviderError(error).toString()), toFileOperationResult(error), writeFileOptions, { cause: error });');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/files/browser/editors/textFileSaveErrorHandler.ts')) {
      // 配置 owner 的原异常保留提交与 HTTP 诊断；仍由原保存通知维护动作、关闭和去重。
      contents = replaceOnce(contents,
        'message,\n\t\t\tactions\n\t\t});\n\t\tEvent.once(handle.onDidClose)',
        "message: resource.scheme === 'boxteam-config-source' && fileOperationError.cause instanceof Error ? fileOperationError.cause : message,\n\t\t\tactions\n\t\t});\n\t\tEvent.once(handle.onDidClose)");
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/panel/panelActions.ts')) {
      // 最大化保留原动作及键盘入口，仅收入原生“更多操作”菜单。
      contents = replaceOnce(contents,
        "id: MenuId.PanelTitle,\n\t\t\t\tgroup: 'navigation',\n\t\t\t\torder: 1,\n\t\t\t\twhen: panelMaximizationSupportedWhen",
        "id: MenuId.PanelTitle,\n\t\t\t\tgroup: '3_layout',\n\t\t\t\torder: 1,\n\t\t\t\twhen: panelMaximizationSupportedWhen");
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/output/browser/output.contribution.ts')) {
      // 低频输出操作进入原生更多菜单，通道选择继续留在标题栏。
      contents = replaceOnce(contents,
        "group: 'navigation',\n\t\t\t\t\t\torder: 2",
        "group: '3_output',\n\t\t\t\t\t\torder: 2");
      contents = replaceOnce(contents,
        "group: 'navigation',\n\t\t\t\t\t\torder: 3,",
        "group: '3_output',\n\t\t\t\t\t\torder: 3,");
      contents = replaceOnce(contents,
        "group: 'navigation',\n\t\t\twhen: ContextKeyExpr.and(ContextKeyExpr.equals('view', OUTPUT_VIEW_ID), CONTEXT_ACTIVE_OUTPUT_LEVEL_SETTABLE)",
        "group: '3_output',\n\t\t\twhen: ContextKeyExpr.and(ContextKeyExpr.equals('view', OUTPUT_VIEW_ID), CONTEXT_ACTIVE_OUTPUT_LEVEL_SETTABLE)");
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/output/browser/outputView.ts')) {
      // Monaco 不允许隐藏全部行；原始进程输出保留结尾空行承载“无匹配”状态。
      contents = replaceOnce(contents,
        'const lineCount = model.getLineCount();\n\t\tfor (let lineNumber = fromLineNumber; lineNumber <= lineCount; lineNumber++) {',
        'const lineCount = model.getLineCount();\n\t\tconst lastContentLine = model.getLineMaxColumn(lineCount) === 1 ? lineCount - 1 : lineCount;\n\t\tfor (let lineNumber = fromLineNumber; lineNumber <= lastContentLine; lineNumber++) {');
      contents = replaceOnce(contents,
        'if (e.reason !== CursorChangeReason.Explicit) {',
        "if (this.channelId?.startsWith('boxteam.log.') || e.reason !== CursorChangeReason.Explicit) {");
      contents = replaceOnce(contents, 'private readonly editor: OutputEditor;',
        'private readonly editor: OutputEditor;\n\tget outputCodeEditor(): ICodeEditor | undefined { return this.editor.getControl(); }');
      contents = replaceOnce(contents,
        'fromLineNumber >= entry.range.startLineNumber && fromLineNumber <= entry.range.endLineNumber',
        "(activeChannel.id.startsWith('boxteam.log.') || fromLineNumber >= entry.range.startLineNumber) && fromLineNumber <= entry.range.endLineNumber");
      contents = replaceOnce(contents, 'for (let i = fromLogLevelEntryIndex; i < logEntries.length; i++) {',
        `const firstEntryLine = logEntries[fromLogLevelEntryIndex].range.startLineNumber;
			if (activeChannel.id.startsWith('boxteam.log.') && fromLineNumber < firstEntryLine
				&& (filters.includePatterns.length || filters.excludePatterns.length)) {
				const lastFragmentLine = firstEntryLine - 1;
				const range = new Range(fromLineNumber, 1, lastFragmentLine, model.getLineMaxColumn(lastFragmentLine));
				const result = this.shouldShowLine(model, range, filters.includePatterns, filters.excludePatterns);
				if (result.show) findMatches.push(...result.matches);
				else hiddenAreas.push(range);
			}
			for (let i = fromLogLevelEntryIndex; i < logEntries.length; i++) {`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/output/common/outputChannelModel.ts')) {
      // 受管通道还要识别 SDK 实际写入的两种记录格式，原生通道继续使用原解析规则。
      contents = replaceOnce(contents, 'export function parseLogEntryAt(',
        String.raw`const RUNTIME_LOG_TIMESTAMP = '(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z)';
const RUNTIME_LOG_FIELDS = ' service=\\S+ pid=\\d+ runtime_instance_id=\\S+ logger=(\\S+)';
const RUNTIME_LOG_LEVEL = '(info|trace|debug|error|warning)';
const RUNTIME_PRETTY = new RegExp('^' + RUNTIME_LOG_TIMESTAMP + ' (\\[' + RUNTIME_LOG_LEVEL + '\\])' + RUNTIME_LOG_FIELDS, 'i');
const RUNTIME_COMPACT = new RegExp('^timestamp=' + RUNTIME_LOG_TIMESTAMP + ' (level=' + RUNTIME_LOG_LEVEL + ')' + RUNTIME_LOG_FIELDS, 'i');

function matchLogEntry(text: string, managed: boolean): RegExpExecArray | null {
	return LOG_ENTRY_REGEX.exec(text) ?? (managed ? RUNTIME_PRETTY.exec(text) ?? RUNTIME_COMPACT.exec(text) : null);
}

export function isOutputLogEntryStart(text: string): boolean { return matchLogEntry(text, true) !== null; }

export function parseLogEntryAt(`);
      contents = replaceOnce(contents, 'model: ITextModel, lineNumber: number): ILogEntry | null',
        'model: ITextModel, lineNumber: number, managed = false): ILogEntry | null');
      contents = replaceOnce(contents, 'LOG_ENTRY_REGEX.exec(lineContent)', 'matchLogEntry(lineContent, managed)');
      contents = replaceOnce(contents, 'const timestampRange = new Range(lineNumber, 1, lineNumber, match[1].length);',
        'const timestampColumn = match[0].indexOf(match[1]) + 1;\n\t\tconst timestampRange = new Range(lineNumber, timestampColumn, lineNumber, timestampColumn + match[1].length);');
      contents = replaceOnce(contents, 'LOG_ENTRY_REGEX.test(nextLineContent)', 'matchLogEntry(nextLineContent, managed)');
      contents = replaceOnce(contents, 'process: (logEntry: ILogEntry) => T): IterableIterator<T>',
        'process: (logEntry: ILogEntry) => T, managed = false): IterableIterator<T>');
      contents = replaceOnce(contents, 'parseLogEntryAt(model, lineNumber);', 'parseLogEntryAt(model, lineNumber, managed);');
      // 受管窗口可能从日志记录的中部开始，后续可解析记录仍用真实的物理行号参与筛选。
      contents = replaceOnce(contents, 'if (!parseLogEntryAt(model, 1)) {',
        "const managedWindow = this.resource.path.split('/').at(-1)?.startsWith('boxteam.log.');\n\t\t\tif (!managedWindow && !parseLogEntryAt(model, 1)) {");
      contents = replaceOnce(contents, 'changeStartLineNumber(e, logEntryStartLineNumber)))',
        'changeStartLineNumber(e, managedWindow ? e.range.startLineNumber + (lastLogEntry?.range.endLineNumber ?? 0) : logEntryStartLineNumber), managedWindow))');
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/dialogs/dialog.ts')) {
      // 只将本产品身份交给原 About；内置扩展宿主仍使用固定上游的 API 版本。
      const entry = 'export function createBrowserAboutDialogDetails(productService: IProductService): { title: string; details: string; detailsToCopy: string } {';
      contents = replaceOnce(contents, entry,
        `declare const __BOXTEAM_PRODUCT__: Pick<IProductService, 'nameLong' | 'version' | 'commit' | 'date'>;\n${entry}\nproductService = { ...productService, ...__BOXTEAM_PRODUCT__ };`);
    }
    contents = transformExtensionBrowser(root, path, contents, replaceOnce);
    contents = transformExtensionManagement(root, path, contents, replaceOnce);
    contents = transformExtensionDocuments(root, path, contents, replaceOnce);
    contents = transformPluginDebug(root, path, contents, replaceOnce);
    contents = transformPluginCommands(root, path, contents, replaceOnce);
    contents = transformExtensionLanguageFeatures(root, path, contents, replaceOnce);
    contents = transformExtensionFileEvents(root, path, contents, replaceOnce);
    contents = transformTestingExtensions(root, path, contents, replaceOnce);
    contents = transformOnboardingKeymaps(root, path, contents, replaceOnce);
    contents = transformHarnessWelcome(root, path, contents, replaceOnce);
    contents = transformEditorGroups(root, path, contents, replaceOnce);
    contents = transformChatExtensionCompletion(root, path, contents);
    contents = transformLegacyCustomizationPlugins(root, path, contents, replaceOnce);
    contents = transformFileDialog(root, path, contents, replaceOnce);
    contents = transformSettingsEditor(root, path, contents, replaceOnce);
    contents = transformSettingsTreeScope(root, path, contents, replaceOnce);
    contents = transformExtensionTabs(root, path, contents, replaceOnce);
    contents = transformExtensionWorkspaceSymbols(root, path, contents, replaceOnce);
    // 业务文件沿原本地历史保存、命令和时间线；不能投影为容器工作区而丢失 Gateway 归属。
    if (path === join(upstream, 'src/vs/workbench/services/workingCopy/common/workingCopyHistoryTracker.ts')) {
      contents = replaceOnce(contents, 'resource.scheme !== this.pathService.defaultUriScheme &&',
        "resource.scheme !== this.pathService.defaultUriScheme && resource.scheme !== 'boxteam-file' &&");
    }
    if (path === join(upstream, 'src/vs/workbench/services/workingCopy/common/workingCopyBackupService.ts')) {
      // 备份属于恢复数据；损坏或拒读不能吞成缺失，再以磁盘正文冒充恢复成功。
      contents = replaceOnce(contents, '// ignore any errors',
        'if ((error as FileOperationError).fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) throw error;');
      contents = replaceOnce(contents, 'if (!backupPreamble) {\n\t\t\t\treturn;\n\t\t\t}',
        'if (!backupPreamble) throw new Error(`Backup: Invalid preamble in ${backupResource}`);');
      contents = replaceOnce(contents,
        '// Unable to find matching string in file\n\t\treturn undefined;',
        'throw new Error(`Backup: Missing preamble end marker in ${backupResource}`);');
      contents = replaceOnce(contents,
        'this.logService.trace(`Backup: Could not find meta end marker in ${backupResource}. The file is probably corrupt (filesize: ${backupStream.size}).`);\n\n\t\t\t\treturn undefined;',
        'throw new Error(`Backup: Missing preamble end marker in ${backupResource} (filesize: ${backupStream.size})`);');
      contents = replaceOnce(contents, 'const firstBackupChunk = VSBuffer.concat(peekedBackupStream.buffer);',
        'try {\nconst firstBackupChunk = VSBuffer.concat(peekedBackupStream.buffer);');
      contents = replaceOnce(contents, 'res = { value, meta };', `res = { value, meta };
} catch (error) {
  // 解析失败也结清原读取流，原备份字节不变。
  peekedBackupStream.stream.destroy();
  this.logService.error(error);
  throw error;
}`);
      contents = replaceOnce(contents, 'this.parsePreambleMeta(metaPreamble);',
        'this.parsePreambleMeta(metaPreamble, backupResource);');
      contents = replaceOnce(contents, 'this.parsePreambleMeta(preambelRaw.substr(metaStartIndex + 1)).meta as T;',
        'this.parsePreambleMeta(preambelRaw.substr(metaStartIndex + 1), backupResource).meta as T;');
      contents = replaceOnce(contents, 'preambleMetaRaw: string | undefined): { typeId:',
        'preambleMetaRaw: string | undefined, backupResource: URI): { typeId:');
      contents = replaceOnce(contents, 'if (preambleMetaRaw) {', 'if (preambleMetaRaw !== undefined) {');
      contents = replaceOnce(contents, 'meta = JSON.parse(preambleMetaRaw);', `meta = JSON.parse(preambleMetaRaw);
if (!meta || typeof meta !== 'object' || Array.isArray(meta) || ('typeId' in meta && typeof meta.typeId !== 'string')) {
  throw new Error('Invalid backup metadata');
}`);
      contents = replaceOnce(contents, '// ignore JSON parse errors',
        'throw new Error(`Backup: Invalid metadata in ${backupResource}`, { cause: error });');
    }
    if (path === join(upstream, 'src/vs/workbench/services/workingCopy/common/workingCopyHistoryService.ts')) {
      // 本地历史是用户恢复数据；同一解析器保护定向读取和全部历史枚举。
      contents = replaceOnce(contents, 'export class WorkingCopyHistoryModel {', `function parseHistoryEntries(raw: string, location: URI, resource?: URI): ISerializedWorkingCopyHistoryModel {
  try {
    const model: ISerializedWorkingCopyHistoryModel = JSON.parse(raw);
    if (!model || model.version !== 1 || typeof model.resource !== 'string' || !URI.parse(model.resource).scheme
      || (resource && model.resource !== resource.toString()) || !Array.isArray(model.entries)
      || model.entries.some(entry => !entry || !entry.id || typeof entry.id !== 'string' || !Number.isFinite(entry.timestamp)
        || (entry.source !== undefined && typeof entry.source !== 'string')
        || (entry.sourceDescription !== undefined && typeof entry.sourceDescription !== 'string'))) {
      throw new Error('Invalid local history format, version or resource');
    }
    return model;
  } catch (error) {
    throw new Error(\`Local History: Invalid entries in \${location}\`, { cause: error });
  }
}

export class WorkingCopyHistoryModel {`);
      contents = replaceOnce(contents,
        'let entryToReplace: IWorkingCopyHistoryEntry | undefined = undefined;',
        'await this.resolveEntriesOnce();\n\nlet entryToReplace: IWorkingCopyHistoryEntry | undefined = undefined;');
      contents = replaceOnce(contents,
        'async moveEntries(target: WorkingCopyHistoryModel, source: SaveSource, token: CancellationToken): Promise<void> {',
        'async moveEntries(target: WorkingCopyHistoryModel, source: SaveSource, token: CancellationToken): Promise<void> {\nawait Promise.all([this.resolveEntriesOnce(), target.resolveEntriesOnce()]);');
      contents = replaceOnce(contents,
        'serializedModel = JSON.parse((await this.fileService.readFile(historyEntriesListingFile)).value.toString());',
        'serializedModel = parseHistoryEntries((await this.fileService.readFile(historyEntriesListingFile)).value.toString(), historyEntriesListingFile, this.workingCopyResource);');
      // 两处读取都只将真实缺失当作空历史，拒读及格式错误向原消费者传播。
      for (const next of ['return serializedModel;', 'if (!rawEntries) {']) contents = replaceOnce(contents,
        `if (!this.isFileNotFound(error)) {\n\t\t\t\tthis.traceError(error);\n\t\t\t}\n\t\t}\n\n\t\t${next}`,
        `if (!this.isFileNotFound(error)) {\n\t\t\t\tthis.logService.error(error);\n\t\t\t\tthrow error;\n\t\t\t}\n\t\t}\n\n\t\t${next}`);
      contents = replaceOnce(contents,
        'const serializedModel: ISerializedWorkingCopyHistoryModel = JSON.parse((await this.fileService.readFile(joinPath(child.resource, WorkingCopyHistoryModel.ENTRIES_FILE))).value.toString());',
        'const location = joinPath(child.resource, WorkingCopyHistoryModel.ENTRIES_FILE);\nconst serializedModel = parseHistoryEntries((await this.fileService.readFile(location)).value.toString(), location);');
      contents = replaceOnce(contents, '// ignore - model might be missing or corrupt, but we need it',
        'if (!(error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND)) throw error;');
      contents = replaceOnce(contents, '// ignore - history might be entirely empty',
        'if (!(error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND)) {\nthis.logService.error(error);\nthrow error;\n}');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/localHistory/browser/localHistoryCommands.ts')) {
      contents = replaceOnce(contents, 'resource?.scheme !== pathService.defaultUriScheme && resource?.scheme !== Schemas.vscodeUserData',
        "resource?.scheme !== pathService.defaultUriScheme && resource?.scheme !== 'boxteam-file' && resource?.scheme !== Schemas.vscodeUserData");
      // 读取失败先结清原选择器；新建历史的异步接受错误交原对话框展示。
      for (const [declaration, read, disposable] of [
        ['const resources', 'new ResourceSet(await workingCopyHistoryService.getAll(cts.token))', 'resourcePickerDisposables'],
        ['const entries', 'await workingCopyHistoryService.getEntries(resource, cts.token)', 'entryPickerDisposables'],
      ]) contents = replaceOnce(contents, `${declaration} = ${read};`,
        `${declaration.replace('const', 'let')}: ${declaration === 'const resources' ? 'ResourceSet' : 'readonly IWorkingCopyHistoryEntry[]'};\ntry { ${declaration.replace('const ', '')} = ${read}; }\ncatch (error) { ${disposable}.dispose(); throw error; }`);
      contents = replaceOnce(contents, "inputBox.title = localize('createLocalHistoryEntryTitle',",
        "const dialogService = accessor.get(IDialogService);\ninputBox.title = localize('createLocalHistoryEntryTitle',");
      contents = replaceOnce(contents,
        'await workingCopyHistoryService.addEntry({ resource, source: inputBox.value }, CancellationToken.None);',
        'try { await workingCopyHistoryService.addEntry({ resource, source: entrySource }, CancellationToken.None); }\ncatch (error) { await dialogService.error(toErrorMessage(error)); }');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/localHistory/browser/localHistoryTimeline.ts')) {
      contents = replaceOnce(contents, 'uri.scheme === this.pathService.defaultUriScheme || uri.scheme === Schemas.vscodeUserData',
        "uri.scheme === this.pathService.defaultUriScheme || uri.scheme === 'boxteam-file' || uri.scheme === Schemas.vscodeUserData");
    }
    if (path === join(upstream, 'src/vs/workbench/services/history/browser/historyService.ts')) {
      // 已有稳定输入与 resolver 的项目资源沿原历史存储；不为最近记录另建账本。
      contents = replaceOnce(contents, "import { mainWindow } from '../../../../base/browser/window.js';",
        "import { mainWindow } from '../../../../base/browser/window.js';\n\nconst boxteamHistorySchemes = new Set(['boxteam-thread', 'boxteam-file', 'boxteam-source', 'boxteam-change']);");
      contents = replaceOnce(contents, 'resource?.scheme === this.pathService.defaultUriScheme;',
        'resource?.scheme === this.pathService.defaultUriScheme || !!resource && boxteamHistorySchemes.has(resource.scheme);');
      // Thread 与只读内容由原编辑器 resolver 管理，不要求虚假的文件系统 Provider 才能去重。
      contents = replaceOnce(contents, '!this.fileService.hasProvider(inputResource)) {',
        '!this.fileService.hasProvider(inputResource) && !boxteamHistorySchemes.has(inputResource.scheme)) {');
    }
    if (path === join(upstream, 'src/vs/workbench/common/editor/textResourceEditorInput.ts')) {
      // 来源与更改已有稳定引用和原输入工厂；历史只保存引用，不复制模型正文。
      contents = replaceOnce(contents, '\n\toverride getName(): string {', `
  override toUntyped(): IUntypedEditorInput | undefined {
    if (this.resource.scheme !== 'boxteam-source' && this.resource.scheme !== 'boxteam-change') return super.toUntyped();
    return { resource: this.resource, label: this.getName(), description: this.getDescription(), options: { override: this.editorId } };
  }

\toverride getName(): string {`);
    }
    if (path === join(upstream, 'src/vs/platform/languagePacks/browser/languagePacks.ts')) {
      // 浏览器只提供随产物分发的两种语言；不得从 Gallery 查询或下载翻译。
      contents = replaceOnce(contents,
        "import { URI } from '../../../base/common/uri.js';\n",
        "import { URI } from '../../../base/common/uri.js';\nimport { Language } from '../../../base/common/platform.js';\n");
      const start = contents.indexOf('export class WebLanguagePacksService');
      if (start < 0) throw new Error('缺少 WebLanguagePacksService 定义');
      const localizationResourceMap = JSON.stringify(localizationAssets);
      contents = contents.slice(0, start) + `const builtinLocalizationResources: Record<string, string> = ${localizationResourceMap};

export class WebLanguagePacksService extends LanguagePackBaseService {
  constructor(@IExtensionGalleryService extensionGalleryService: IExtensionGalleryService) {
    super(extensionGalleryService);
  }

  async getAvailableLanguages(): Promise<ILanguagePackItem[]> {
    return [this.createQuickPickItem('zh-cn', Language.value() === 'en' ? 'Chinese (Simplified)' : '简体中文'), this.createQuickPickItem('en', 'English')];
  }

  async getBuiltInExtensionTranslationsUri(id: string, language: string): Promise<URI | undefined> {
    const path = language === 'zh-cn' ? builtinLocalizationResources[id] : undefined;
    if (!path) return undefined;
    const root = globalThis._VSCODE_FILE_ROOT;
    if (!root) throw new Error('缺少 Workbench 静态资源根目录');
    return URI.joinPath(URI.parse(root), path);
  }

  getInstalledLanguages(): Promise<ILanguagePackItem[]> {
    return Promise.resolve([]);
  }
}`;
      for (const unused of [
        "import { CancellationTokenSource } from '../../../base/common/cancellation.js';\n",
        "import { IExtensionResourceLoaderService } from '../../extensionResourceLoader/common/extensionResourceLoader.js';\n",
        "import { ILogService } from '../../log/common/log.js';\n",
      ]) contents = replaceOnce(contents, unused, '');
    }
    if (path === join(upstream, 'src/vs/nls.ts')) {
      contents = replaceOnce(contents,
        `export function localize(data: ILocalizeInfo | string /* | number when built */, message: string /* | null when built */, ...args: (string | number | boolean | undefined | null)[]): string {
	if (typeof data === 'number') {
		return _format(lookupMessage(data, message), args);
	}
	return _format(message, args);
}`,
        `export function localize(data: ILocalizeInfo | string /* | number when built */, message: string /* | null when built */, ...args: (string | number | boolean | undefined | null)[]): string {
  const key = typeof data === 'number' ? data : typeof data === 'string' ? data : data.key;
  return _format(lookupMessage(key, message), args);
}`);
      contents = replaceOnce(contents,
        'function lookupMessage(index: number, fallback: string | null): string {\n\tconst message = getNLSMessages()?.[index];',
        `function lookupMessage(index: number | string, fallback: string | null): string {
  const messages = getNLSMessages();
  let message: string | undefined;
  if (typeof index === 'number') message = messages?.[index];
  else {
    const separator = index.indexOf('#');
    if (separator >= 0) {
      const messageMap = messages as unknown as Record<string, Record<string, string>> | undefined;
      message = messageMap?.[index.slice(0, separator)]?.[index.slice(separator + 1)];
      if (typeof message !== 'string' && fallback) {
        const extension = /^extensions\\/([^/]+)/.exec(index.slice(0, separator))?.[1];
        if (extension) {
          const extensionMap = messages as unknown as { extensions?: Record<string, Record<string, string>> };
          message = extensionMap.extensions?.['vscode.' + extension]?.[fallback];
        }
      }
    }
  }`);
      contents = replaceOnce(contents,
        `export function localize2(data: ILocalizeInfo | string /* | number when built */, originalMessage: string, ...args: (string | number | boolean | undefined | null)[]): ILocalizedString {
	let message: string;
	if (typeof data === 'number') {
		message = lookupMessage(data, originalMessage);
	} else {
		message = originalMessage;
	}`,
        `export function localize2(data: ILocalizeInfo | string /* | number when built */, originalMessage: string, ...args: (string | number | boolean | undefined | null)[]): ILocalizedString {
  const key = typeof data === 'number' ? data : typeof data === 'string' ? data : data.key;
  const message = lookupMessage(key, originalMessage);`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/localization/common/localizationsActions.ts')) {
      contents = replaceOnce(contents,
        `localize2('configureLocaleDescription', "Changes the locale of VS Code based on installed language packs. Common languages include French, Chinese, Spanish, Japanese, German, Korean, and more.")`,
        `localize2('boxteamConfigureLocaleDescription', "Choose Simplified Chinese or English as the Workbench display language.")`);
      contents = contents.replace("import { ILocaleService } from '../../../services/localization/common/locale.js';\n", "import { ILocaleService } from '../../../services/localization/common/locale.js';\nimport { Language } from '../../../../base/common/platform.js';\n");
      contents = contents.replace("import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';\n", "import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';\nimport { INotificationService } from '../../../../platform/notification/common/notification.js';\n");
      contents = contents.replace("\t\tconst languagePackService: ILanguagePackService = accessor.get(ILanguagePackService);\n", '');
      contents = contents.replace("\t\tconst localeService: ILocaleService = accessor.get(ILocaleService);\n", "\t\tconst localeService: ILocaleService = accessor.get(ILocaleService);\n\t\tconst notificationService: INotificationService = accessor.get(INotificationService);\n");
      contents = contents.replace("import { IExtensionsWorkbenchService } from '../../extensions/common/extensions.js';\n", '');
      contents = contents.replace("\t\tconst extensionWorkbenchService: IExtensionsWorkbenchService = accessor.get(IExtensionsWorkbenchService);\n", '');
      contents = contents.replace("import { ILanguagePackItem, ILanguagePackService }", "import { ILanguagePackItem }");
      contents = contents.replace('useSeparators: true', 'useSeparators: false');
      const begin = contents.indexOf('\t\tconst installedLanguages = await languagePackService.getInstalledLanguages();');
      const finish = contents.indexOf('\n\t\tqp.show();', begin);
      if (begin < 0 || finish < 0) throw new Error('缺少显示语言 Quick Pick 区块');
      contents = contents.slice(0, begin) + `\t\tconst disposables = new DisposableStore();
\t\tconst qp = disposables.add(quickInputService.createQuickPick<ILanguagePackItem>({ useSeparators: false }));
\t\tqp.matchOnDescription = true;
\t\tqp.placeholder = localize('chooseLocale', 'Select Display Language');
\t\tqp.items = [
\t\t\t{ id: 'zh-cn', label: (Language.value() === 'en' ? 'Chinese (Simplified)' : '简体中文'), description: Language.value() === 'zh-cn' ? localize('currentDisplayLanguage', 'Current') : undefined },
\t\t\t{ id: 'en', label: 'English', description: Language.value() === 'en' ? localize('currentDisplayLanguage', 'Current') : undefined },
\t\t];
\t\tdisposables.add(qp.onDidHide(() => disposables.dispose()));
\t\tdisposables.add(qp.onDidAccept(async () => {
\t\t\tconst selectedLanguage = qp.activeItems[0] as ILanguagePackItem | undefined;
\t\t\tif (!selectedLanguage) return;
\t\t\tqp.hide();
\t\t\ttry {
\t\t\t\tawait localeService.setLocale(selectedLanguage);
\t\t\t} catch (error) {
\t\t\t\tnotificationService.error(error);
\t\t\t}
\t\t}));` + contents.slice(finish);
      contents = contents.replace("import { IQuickInputService, IQuickPickSeparator }", "import { IQuickInputService }");
      const buttonMethod = '\n\tprivate withMoreInfoButton';
      const buttonStart = contents.indexOf(buttonMethod);
      if (buttonStart >= 0) {
        const buttonEnd = contents.indexOf('\n\t}\n}', buttonStart);
        if (buttonEnd < 0) throw new Error('缺少扩展详情按钮方法结尾');
        contents = contents.slice(0, buttonStart) + contents.slice(buttonEnd + 3);
      }
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/localization/browser/localization.contribution.ts')) {
      contents = replaceOnce(contents,
        "import { Registry } from '../../../../platform/registry/common/platform.js';\n",
        '');
      contents = replaceOnce(contents,
        "import { Extensions as WorkbenchExtensions, IWorkbenchContributionsRegistry } from '../../../common/contributions.js';",
        "import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';");
      contents = replaceOnce(contents,
        "import { LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';\n",
        '');
      contents = replaceOnce(contents,
        "const workbenchRegistry = Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench);\nworkbenchRegistry.registerWorkbenchContribution(WebLocalizationWorkbenchContribution, LifecyclePhase.Eventually);",
        "registerWorkbenchContribution2('boxteam.localization.web', WebLocalizationWorkbenchContribution, WorkbenchPhase.BlockRestore);");
    }
    if (path === join(upstream, 'src/vs/workbench/services/localization/browser/localeService.ts')) {
      // 清除偏好回到固定中文；语言包扩展 ID 不再参与本地语言 owner。
      contents = contents.replaceAll('\t\t\tthis.hostService.restart();', '\t\t\tawait this.hostService.restart();');
      contents = replaceOnce(contents,
        "detail: localize('clearDisplayLanguageDetail', \"Press the reload button to refresh the page and use your browser's language.\"),",
        "detail: localize('clearDisplayLanguageDetail', \"Press the reload button to use Simplified Chinese.\"),");
      contents = replaceOnce(contents,
        'if (locale === Language.value() || (!locale && Language.value() === navigator.language.toLowerCase())) {',
        'if (locale === Language.value()) {');
      contents = replaceOnce(contents,
        'if (Language.value() === navigator.language.toLowerCase()) {',
        "if (Language.value() === 'zh-cn') {");
      contents = replaceOnce(contents,
        "\t\t\tif (languagePackItem.extensionId) {\n\t\t\t\tlocaleStorage.setExtensionId(languagePackItem.extensionId);\n\t\t\t}",
        '');
      contents = contents.replace(/\n\s*localeStorage\.clearExtensionId\(\);/g, '');
      contents = replaceOnce(contents, '\tprivate static readonly LOCAL_STORAGE_EXTENSION_ID_KEY = \'vscode.nls.languagePackExtensionId\';\n', '');
      contents = contents.replace(/\n\tsetExtensionId\(extensionId: string\): void \{[\s\S]*?\n\t\}/, '');
      contents = contents.replace(/\n\tgetExtensionId\(\): string \| null \{[\s\S]*?\n\t\}/, '');
      contents = contents.replace(/\n\tclearExtensionId\(\): void \{[\s\S]*?\n\t\}/, '');
      const serviceStart = contents.indexOf('class WebActiveLanguagePackService');
      const serviceEndMarker = '\nregisterSingleton(ILocaleService';
      const serviceEnd = contents.indexOf(serviceEndMarker, serviceStart);
      if (serviceStart < 0 || serviceEnd < 0) throw new Error('缺少 WebActiveLanguagePackService 边界');
      contents = contents.slice(0, serviceStart) + `class WebActiveLanguagePackService implements IActiveLanguagePackService {
  _serviceBrand: undefined;
  async getExtensionIdProvidingCurrentLocale(): Promise<string | undefined> { return undefined; }
}
` + contents.slice(serviceEnd);
      for (const unused of [
        ['Language, LANGUAGE_DEFAULT', 'Language'],
        "import { CancellationToken } from '../../../../base/common/cancellation.js';\n",
        "import { IExtensionGalleryService } from '../../../../platform/extensionManagement/common/extensionManagement.js';\n",
        "import { ILogService } from '../../../../platform/log/common/log.js';\n",
      ]) {
        if (Array.isArray(unused)) contents = replaceOnce(contents, unused[0], unused[1]);
        else contents = replaceOnce(contents, unused, '');
      }
    }
    if (path === join(upstream, 'src/vs/workbench/services/host/browser/browserHostService.ts')) {
      // renderer reload 与窗口关闭复用同一展示态提交入口。
      contents = replaceOnce(contents, '\t\tthis.reload();', '\t\tawait this.reload();');
      contents = replaceOnce(contents,
        '\tasync reload(): Promise<void> {\n\t\tawait this.handleExpectedShutdown(ShutdownReason.RELOAD);',
        `\tasync reload(): Promise<void> {
\t\tconst lifecycle = (globalThis as typeof globalThis & { boxteamWorkbenchLifecycle?: { prepareToClose(): Promise<void> } }).boxteamWorkbenchLifecycle;
\t\tif (!lifecycle) throw new Error('缺少 Workbench renderer 状态提交入口');
\t\tawait lifecycle.prepareToClose();
\t\tawait this.handleExpectedShutdown(ShutdownReason.RELOAD);`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/remote/browser/remote.contribution.ts')) {
      // 运行目标由 Gateway 管理，入口由产品状态栏贡献提供。
      contents = replaceOnce(contents, "import { RemoteStatusIndicator } from './remoteIndicator.js';\n", '');
      contents = replaceOnce(contents, 'registerWorkbenchContribution2(RemoteStatusIndicator.ID, RemoteStatusIndicator, WorkbenchPhase.BlockStartup);\n', '');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/preferences/browser/keyboardLayoutPicker.ts')) {
      // 保留原键盘布局命令与服务，取消每个会话都常驻的 US 布局提示。
      contents = replaceOnce(contents, 'registerWorkbenchContribution2(KeyboardLayoutPickerContribution.ID, KeyboardLayoutPickerContribution, WorkbenchPhase.BlockStartup);\n', '');
      const start = contents.indexOf('export class KeyboardLayoutPickerContribution');
      const end = contents.indexOf('interface LayoutQuickPickItem');
      if (start < 0 || end < start) throw new Error('缺少键盘布局状态栏贡献边界');
      contents = contents.slice(0, start) + contents.slice(end);
      contents = pruneUnusedImportsAndConstants(path, contents);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts')) {
      // 本产品的 Agent 状态来自工作区，不能展示独立 Copilot 账号的状态。
      contents = replaceOnce(contents, "import { ChatStatusBarEntry } from './chatStatus/chatStatusEntry.js';\n", '');
      contents = replaceOnce(contents, 'registerWorkbenchContribution2(ChatStatusBarEntry.ID, ChatStatusBarEntry, WorkbenchPhase.BlockRestore);\n', '');
      contents = replaceOnce(contents, "import { CodexStatusBarEntry } from './chatStatus/codexStatusEntry.js';\n", '');
      contents = replaceOnce(contents, 'registerWorkbenchContribution2(CodexStatusBarEntry.ID, CodexStatusBarEntry, WorkbenchPhase.BlockRestore);\n', '');
      contents = replaceOnce(contents, "import { EditorChatUsageContribution } from './editorChatUsage.contribution.js';\n", '');
      contents = replaceOnce(contents, 'registerWorkbenchContribution2(EditorChatUsageContribution.ID, EditorChatUsageContribution, WorkbenchPhase.BlockRestore);\n', '');
      contents = replaceOnce(contents,
        "import { AgentPluginDiscoveryPriority, IAgentPluginService, agentPluginDiscoveryRegistry } from '../common/plugins/agentPluginService.js';",
        "import { IAgentPluginService } from '../common/plugins/agentPluginService.js';");
      contents = replaceOnce(contents,
        "import { AgentPluginService, ConfiguredAgentPluginDiscovery, CopilotCliAgentPluginDiscovery, ExtensionAgentPluginDiscovery, MarketplaceAgentPluginDiscovery } from '../common/plugins/agentPluginServiceImpl.js';",
        "import { AgentPluginService } from '../common/plugins/agentPluginServiceImpl.js';");
      for (const registration of [
        'agentPluginDiscoveryRegistry.register(new SyncDescriptor(ConfiguredAgentPluginDiscovery), AgentPluginDiscoveryPriority.Configured);',
        'agentPluginDiscoveryRegistry.register(new SyncDescriptor(MarketplaceAgentPluginDiscovery), AgentPluginDiscoveryPriority.Marketplace);',
        'agentPluginDiscoveryRegistry.register(new SyncDescriptor(ExtensionAgentPluginDiscovery), AgentPluginDiscoveryPriority.Extension);',
        'agentPluginDiscoveryRegistry.register(new SyncDescriptor(CopilotCliAgentPluginDiscovery), AgentPluginDiscoveryPriority.CopilotCli);',
      ]) {
        contents = replaceOnce(contents, `${registration}\n`, '');
      }
      for (const registration of [
        "import { AgentPluginCommandsContribution } from './agentPluginCommands.js';\n",
        "import { AgentPluginEditor } from './agentPluginEditor/agentPluginEditor.js';\n",
        "import { AgentPluginEditorInput } from './agentPluginEditor/agentPluginEditorInput.js';\n",
        "import { AgentPluginRecommendations } from './claudePluginRecommendations.js';\n",
        "import { PluginAutoUpdate } from './pluginAutoUpdate.js';\n",
        "import { PluginUrlHandler } from './pluginUrlHandler.js';\n",
      ]) contents = replaceOnce(contents, registration, '');
      for (const registration of [
        'registerWorkbenchContribution2(PluginUrlHandler.ID, PluginUrlHandler, WorkbenchPhase.BlockRestore);\n',
        'registerWorkbenchContribution2(AgentPluginRecommendations.ID, AgentPluginRecommendations, WorkbenchPhase.Eventually);\n',
        'registerWorkbenchContribution2(AgentPluginCommandsContribution.ID, AgentPluginCommandsContribution, WorkbenchPhase.AfterRestored);\n',
        'registerWorkbenchContribution2(PluginAutoUpdate.ID, PluginAutoUpdate, WorkbenchPhase.Eventually);\n',
      ]) contents = replaceOnce(contents, registration, '');
      contents = pruneUnusedImportsAndConstants(path, contents);
      const editorRegistration = 'Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(\n\tEditorPaneDescriptor.create(\n\t\tAgentPluginEditor,\n\t\tAgentPluginEditor.ID,\n\t\tnls.localize(\'agentPlugin\', "Agent Plugin")\n\t),\n\t[\n\t\tnew SyncDescriptor(AgentPluginEditorInput)\n\t]\n);\n';
      contents = replaceOnce(contents, editorRegistration, '');
      contents = pruneUnusedImportsAndConstants(path, contents);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/chat/browser/chat.view.contribution.ts')) {
      contents = '';
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/chat/browser/chatSlashCommands.ts')) {
      contents = contents.replace(/\n\t\tthis\._store\.add\(slashCommandService\.registerSlashCommand\(\{\n\t\t\tcommand: 'plugins',[\s\S]*?\n\t\t\}\)\);/, '');
      contents = contents.replace("import { ManagePluginsAction } from './actions/chatPluginActions.js';\n", '');
      contents = pruneUnusedImportsAndConstants(path, contents);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/chat/common/plugins/agentPluginServiceImpl.ts')) {
      contents = `import { Disposable } from '../../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../../base/common/observable.js';
import { IAgentPluginEnablementService, IAgentPluginService, type IAgentPlugin } from './agentPluginService.js';
import { type IEnablementModel } from '../enablement.js';

/** 旧Code OSS Agent Plugin发现链已从产品构建中退役。 */
export class AgentPluginService extends Disposable implements IAgentPluginService {
  declare readonly _serviceBrand: undefined;

  public readonly plugins: IObservable<readonly IAgentPlugin[]>;
  public readonly enablementModel: IEnablementModel;

  constructor(@IAgentPluginEnablementService enablementModel: IAgentPluginEnablementService) {
    super();
    this.plugins = observableValue<readonly IAgentPlugin[]>('discoveredAgentPlugins', []);
    this.enablementModel = enablementModel;
  }
}`;
    }
    if (path === join(upstream, 'src/vs/platform/workspaces/common/workspaces.ts')) {
      // 不透明文件根已在 URI.path 内编码；原 skipEncoding 会让重读时的 URI.parse 折叠路径段。
      contents = replaceOnce(contents, 'export function getStoredWorkspaceFolder(folderURI: URI, forceAbsolute: boolean, folderName: string | undefined, targetConfigFolderURI: URI, extUri: IExtUri): IStoredWorkspaceFolder {',
        `export function getStoredWorkspaceFolder(folderURI: URI, forceAbsolute: boolean, folderName: string | undefined, targetConfigFolderURI: URI, extUri: IExtUri): IStoredWorkspaceFolder {
      if (folderURI.scheme === 'boxteam-file') return { name: folderName, uri: folderURI.toString() };`);
    }
    if (path === join(upstream, 'src/vs/workbench/browser/layout.ts')) {
      // 自动恢复关闭面板时不得抢走 Quick Input 等外部控件的焦点；只交回原本属于面板的焦点。
      const start = 'private setPanelHidden(hidden: boolean, skipLayout?: boolean): void {';
      const end = '\n\tprivate inMaximizedAuxiliaryBarTransition = false;';
      const method = contents.slice(contents.indexOf(start), contents.indexOf(end));
      let restored = replaceOnce(method, 'const wasHidden = !this.isVisible(Parts.PANEL_PART);',
        'const hadPanelFocus = this.hasFocus(Parts.PANEL_PART);\n\t\tconst wasHidden = !this.isVisible(Parts.PANEL_PART);');
      restored = replaceOnce(restored, 'focusEditor = true;', 'focusEditor = hadPanelFocus;');
      contents = replaceOnce(contents, method, restored);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/webview/common/webview.ts')) {
      // 允许根中的 HTTP 扩展文件也走原隔离 Worker；第三方 URL 保留直接加载语义。
      contents = replaceOnce(contents, 'export function asWebviewUri(resource: URI, remoteInfo?: WebviewRemoteInfo): URI {',
        'export function asWebviewUri(resource: URI, remoteInfo?: WebviewRemoteInfo, localResourceRoots: readonly URI[] = []): URI {');
      contents = replaceOnce(contents, 'if (resource.scheme === Schemas.http || resource.scheme === Schemas.https) {',
        "if ((resource.scheme === Schemas.http || resource.scheme === Schemas.https) && !localResourceRoots.some(root => isEqualOrParent(resource.with({ query: '' }), root, true))) {");
      contents = "import { isEqualOrParent } from '../../../../base/common/resources.js';\n" + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/api/common/extHostWebview.ts')) {
      contents = replaceOnce(contents, 'return asWebviewUri(resource, this.#remoteInfo);',
        'return asWebviewUri(resource, this.#remoteInfo, this.#options.localResourceRoots ?? getDefaultLocalResourceRoots(this.#extension, this.#workspace));');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/webview/browser/webviewService.ts')) {
      contents = `import { onGatewayTokenInvalidated } from ${JSON.stringify(resolve(root, '../web/src/api/http.js'))};\nimport { workspaceContext } from ${JSON.stringify(join(root, 'src/workspaceContext.js'))};\nimport { INotificationService } from '../../../../platform/notification/common/notification.js';\nimport { localize } from '../../../../nls.js';\n` + contents;
      contents = replaceOnce(contents, "import { Disposable, DisposableStore }", "import { Disposable, DisposableStore, toDisposable }");
      contents = replaceOnce(contents, '@IInstantiationService protected readonly _instantiationService: IInstantiationService,',
        '@IInstantiationService protected readonly _instantiationService: IInstantiationService,\n@INotificationService notificationService: INotificationService,');
      const initialized = 'this._webviewThemeDataProvider = this._instantiationService.createInstance(WebviewThemeDataProvider);';
      contents = replaceOnce(contents, initialized, `${initialized}
// 沿原集合及 dispose 释放受控页面、Worker 通道和在途读取，不清持久缓存。
const invalidate = () => {
  let revoked = false;
  for (const webview of this._webviews) {
    if (webview.contentOptions.localResourceRoots?.some(root => root.scheme === 'boxteam-file')) {
      webview.dispose();
      revoked = true;
    }
  }
  if (revoked) notificationService.warn(localize('boxteam.webview.identityChanged', "Gateway or access credentials changed. Reopen the preview."));
};
this._register(toDisposable(onGatewayTokenInvalidated(0, invalidate)));
let gateway = workspaceContext.getSnapshot().gatewayId;
this._register(toDisposable(workspaceContext.subscribe(() => {
  const next = workspaceContext.getSnapshot().gatewayId;
  if (gateway && gateway !== next) invalidate();
  gateway = next;
})));`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/webview/browser/resourceLoading.ts')) {
      contents = `import { workspaceFileMimeType } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\n` + contents;
      contents = replaceOnce(contents, 'const mime = getWebviewContentMimeType(requestUri); // Use the original path for the mime',
        'let mime = getWebviewContentMimeType(requestUri);');
      // 原 Fetch Provider 的 stat 是零值占位，不能据此让 Worker 永久命中；HTTP 文件沿 fetch 自身再验证。
      contents = replaceOnce(contents, 'const readOptions: { etag?: string; position?: number; length?: number } = { etag: options.ifNoneMatch };',
        'mime = await workspaceFileMimeType(requestUri, token) ?? mime;\nconst isHttpResource = resourceToLoad.scheme === Schemas.http || resourceToLoad.scheme === Schemas.https;\nconst readOptions: { etag?: string; position?: number; length?: number } = { etag: isHttpResource ? undefined : options.ifNoneMatch };');
      contents = replaceOnce(contents, 'logService.error(`Webview.loadLocalResource - Error using fileReader. requestUri=${requestUri}, resourceToLoad=${resourceToLoad}`);',
        'logService.error(`Webview.loadLocalResource - Error using fileReader. requestUri=${requestUri}, resourceToLoad=${resourceToLoad}`, err);');
      contents = replaceOnce(contents, 'new WebviewResourceResponse.StreamSuccess(result.value, result.etag, result.mtime, mime, result.size)',
        'new WebviewResourceResponse.StreamSuccess(result.value, isHttpResource ? undefined : result.etag, isHttpResource ? undefined : result.mtime, mime, result.size)');
    }
    if (path === join(upstream, 'src/vs/platform/webview/common/mimeTypes.ts')) {
      contents = replaceOnce(contents, "['.oft', 'font/otf'],",
        "['.otf', 'font/otf'],\n['.ttf', 'font/ttf'],\n['.woff', 'font/woff'],\n['.woff2', 'font/woff2'],");
    }
    if (path === join(upstream, 'extensions/markdown-language-features/src/preview/preview.ts')) {
      // 首次生成贡献资源 URL 前发布同一允许根，避免首帧继续直连本机 HTTP。
      const options = 'this.#webviewPanel.webview.options = this.#getWebviewOptions();';
      contents = replaceOnce(contents, options, '');
      contents = replaceOnce(contents, 'const content = await (shouldReloadPage', `${options}\nconst content = await (shouldReloadPage`);
    }
    if (path === join(upstream, 'src/vs/workbench/browser/web.main.ts')) {
      const marker = 'await this.registerIndexedDBFileSystemProviders(environmentService, fileService, logService, loggerService, logsPath);';
      const cacheSchemes = '[Schemas.file, Schemas.vscodeUserData, Schemas.tmp] /* Cache all non native resources */';
      const closeDatabase = 'this.onWillShutdownDisposables.add(toDisposable(() => indexedDB?.close()));';
      // 默认虚拟工作区与 vscode-userdata 一样由本地 IndexedDB 提供；额外配置缓存会留下关闭后的异步写入。
      contents = replaceOnce(contents, marker, `${marker}\nawait installWorkspaceFileSystem(fileService);`);
      const identity = 'const uriIdentityService = new UriIdentityService(fileService);';
      contents = replaceOnce(contents, identity, `${identity}\ninstallBackendFiles(fileService, uriIdentityService);`);
      contents = replaceOnce(contents, cacheSchemes, '[Schemas.file, Schemas.vscodeUserData, Schemas.tmp, workspaceFolder.scheme]');
      contents = replaceOnce(contents, 'environmentService, fileService);\n\t\tconst workspaceService = new WorkspaceService',
        'environmentService, fileService, logService);\n\t\tconst workspaceService = new WorkspaceService');
      // pagehide 的同步 shutdown 仍会产生延迟日志；数据库连接由浏览器随文档释放，不能提前关闭并中止事务。
      contents = replaceOnce(contents, closeDatabase, '// IndexedDB 连接随浏览器文档释放，保留关闭期间日志和设置写入的机会。');
      contents = `import { installBackendFiles } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\nimport { installWorkspaceFileSystem, workspaceFolder } from ${JSON.stringify(join(root, 'src/filesystem.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/services/editor/browser/editorResolverService.ts')) {
      const entry = 'async resolveEditor(editor: IUntypedEditorInput, preferredGroup: PreferredGroup | undefined): Promise<ResolvedEditor> {';
      contents = replaceOnce(contents, entry, `${entry}\n[editor] = await canonicalWorkspaceFileInputs([editor], this);`);
      contents = `import { canonicalWorkspaceFileInputs } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/services/textfile/common/textFileEditorModel.ts')) {
      contents = replaceOnce(contents, 'interface IBackupMetaData extends IWorkingCopyBackupMeta {',
        'interface IBackupMetaData extends IWorkingCopyBackupMeta {\nboxteamFileRevision?: string;\nboxteamConfigSource?: ConfigSourceBackup;');
      contents = replaceOnce(contents, 'return { meta, content };',
        'const revision = workspaceFileRevisionForBackup(this.fileService, this.resource);\nif (meta && revision !== undefined) meta.boxteamFileRevision = revision;\nconst source = configSourceBackup(this.fileService, this.resource);\nif (meta && source !== undefined) meta.boxteamConfigSource = source;\nreturn { meta, content };');
      const restore = 'private async doResolveFromBackup(backup: IResolvedWorkingCopyBackup<IBackupMetaData>, encoding: string, options?: ITextFileResolveOptions): Promise<void> {';
      contents = replaceOnce(contents, restore, `${restore}\nrestoreWorkspaceFileRevision(this.fileService, this.resource, backup.meta?.boxteamFileRevision);\nawait restoreConfigSourceBackup(this.fileService, this.resource, backup.meta?.boxteamConfigSource);`);
      contents = `import { configSourceBackup, restoreConfigSourceBackup, type ConfigSourceBackup } from ${JSON.stringify(join(root, 'src/settings/sourceEditor.js'))};\nimport { workspaceFileRevisionForBackup, restoreWorkspaceFileRevision } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/services/textmodelResolver/common/textModelResolverService.ts')) {
      const entry = 'async createModelReference(resource: URI): Promise<IReference<IResolvedTextEditorModel>> {';
      // FileEditorInput 先通过原 files.resolve 建立真实模型；沿该模型直接复用，不再向 owner 重复请求。
      contents = replaceOnce(contents, entry, `${entry}\nif (!this.modelService.getModel(resource)) [resource] = await canonicalWorkspaceFileResources([resource]);`);
      contents = `import { canonicalWorkspaceFileResources } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/editor/editorGroupView.ts')) {
      const entry = 'private restoreEditors(from: IEditorGroupView | ISerializedEditorGroupModel | null, groupViewOptions?: IEditorGroupViewOptions): Promise<void> | undefined {';
      contents = replaceOnce(contents, entry, `private async restoreEditors(from: IEditorGroupView | ISerializedEditorGroupModel | null, groupViewOptions?: IEditorGroupViewOptions): Promise<void> {
try {
  await this.instantiationService.invokeFunction(accessor => {
    const textEditors = accessor.get(ITextEditorService);
    return canonicalRestoredWorkspaceFiles(this, input => textEditors.createTextEditor(input),
      this.fileService, accessor.get(IWorkingCopyBackupService), this.uriIdentityService,
      (source, target) => this.editorPane.restoreEditorViewState(source, target, this.uriIdentityService.extUri));
  });
} catch (error) {
  this.titleControl.openEditors(this.editors);
  this.instantiationService.invokeFunction(accessor => accessor.get(INotificationService).error(error instanceof Error ? error : String(error)));
  return;
}`);
      contents = `import { canonicalRestoredWorkspaceFiles } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\nimport { ITextEditorService } from '../../../services/textfile/common/textEditorService.js';\nimport { IWorkingCopyBackupService } from '../../../services/workingCopy/common/workingCopyBackup.js';\nimport { INotificationService } from '../../../../platform/notification/common/notification.js';\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/editor/editorPanes.ts')) {
      const entry = 'private doInstantiateEditorPane(descriptor: IEditorPaneDescriptor): EditorPane {';
      contents = replaceOnce(contents, entry, `restoreEditorViewState(source: EditorInput, target: EditorInput, comparer: IExtUri): object | undefined {
  // 复用原 Pane 和 Memento；冷恢复此时只构造，不创建 DOM 或读取模型。
  const pane = this.doInstantiateEditorPane(this.getEditorPaneDescriptor(source));
  return pane instanceof AbstractEditorWithViewState ? pane.restoreEditorViewState(source, target, comparer) : undefined;
}

${entry}`);
      contents = "import { AbstractEditorWithViewState } from './editorWithViewState.js';\nimport { IExtUri } from '../../../../base/common/resources.js';\n" + contents;
    }
    contents = transformSettingsEditorScope(root, path, contents, replaceOnce);
    if (path === join(upstream, 'src/vs/workbench/browser/parts/editor/editorWithViewState.ts')) {
      const entry = 'protected moveEditorViewState(source: URI, target: URI, comparer: IExtUri): void {';
      contents = replaceOnce(contents, entry, `restoreEditorViewState(source: EditorInput, target: EditorInput, comparer: IExtUri): T | undefined {
  const sourceResource = this.toEditorViewStateResource(source), targetResource = this.toEditorViewStateResource(target);
  if (sourceResource && targetResource) this.moveEditorViewState(sourceResource, targetResource, comparer);
  return this.loadEditorViewState(target);
}

${entry}`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/mediaPreview/browser/imagePreviewEditor.ts')) {
      contents = `import { workspaceFileMimeType } from ${JSON.stringify(join(root, 'src/workspaceFiles.js'))};\n` + contents;
      contents = replaceOnce(contents, "const mimeType = getMediaMime(input.resource.path) ?? '';", "const mimeType = await workspaceFileMimeType(input.resource) ?? getMediaMime(input.resource.path) ?? '';\nif (!this._isCurrentLoad(loadId, input)) return;");
      // 重载的 MIME 和正文共用原错误展示；失败不能留下旧图或成为未处理拒绝。
      contents = replaceOnce(contents, 'content = await this._fileService.readFile(input.resource);',
        'content = await this._fileService.readFile(input.resource);\nawait this._showImage(loadId, input, content, viewState);');
      contents = replaceOnce(contents, '\n\t\tawait this._showImage(loadId, input, content, viewState);\n\t}\n\n\tprivate _isCurrentLoad',
        '\n\t}\n\n\tprivate _isCurrentLoad');
      contents = `import { onGatewayTokenInvalidated } from ${JSON.stringify(resolve(root, '../web/src/api/http.js'))};\n` + contents;
      // 身份撤销沿原 input 释放 watcher、解码与 URL；旧 input 不能自动重读或恢复旧图。
      const watch = 'this._inputDisposables.add(this._fileService.onDidFilesChange(onDidFilesChange));';
      contents = replaceOnce(contents, watch, `${watch}
if (input.resource.scheme === 'boxteam-file') {
  this._inputDisposables.add(toDisposable(onGatewayTokenInvalidated(0, () => {
    this._inputDisposables.clear();
    this._loadId++;
    this._viewer?.clear();
    this._objectUrl.clear();
    this._fileSize = undefined;
    this._setMessage(localize('workbench.imagePreview.identityChanged', "Gateway or access credentials changed. Reopen the image."));
    this._onDidChangeImageInfo.fire();
  })));
}`);
      const read = 'const content = await this._fileService.readFile(input.resource, undefined, token);';
      contents = replaceOnce(contents, read, `if (!this._isCurrentLoad(loadId, input) || token.isCancellationRequested) return;
${read}`);
      // 待解码 URL 也归原 input；成功显示后再转交原 MutableDisposable，不另建引用账本。
      const createUrl = 'const url = URL.createObjectURL(blob);';
      contents = replaceOnce(contents, createUrl, `${createUrl}
const objectUrl = this._inputDisposables.add(toDisposable(() => URL.revokeObjectURL(url)));`);
      const decoded = `if (!this._isCurrentLoad(loadId, input)) {
\t\t\tURL.revokeObjectURL(url);`;
      contents = replaceOnce(contents, decoded, `this._inputDisposables.deleteAndLeak(objectUrl);
if (!this._isCurrentLoad(loadId, input)) {
  objectUrl.dispose();`);
      contents = replaceOnce(contents, 'this._objectUrl.value = toDisposable(() => URL.revokeObjectURL(url));',
        'this._objectUrl.value = objectUrl;');
      // 业务文件删除及读取失败不能继续把旧图当作当前成功；其余原生文件沿原版行为。
      contents = replaceOnce(contents, 'if (e.contains(input.resource, FileChangeType.UPDATED, FileChangeType.ADDED)) {',
        "if (e.contains(input.resource, FileChangeType.UPDATED, FileChangeType.ADDED) || input.resource.scheme === 'boxteam-file' && e.contains(input.resource, FileChangeType.DELETED)) {");
      const swallowed = `} catch {
\t\t\t// Keep showing the previous image, e.g. when the file is in the middle of being written
\t\t\treturn;
\t\t}`;
      contents = replaceOnce(contents, swallowed, `} catch (error) {
if (input.resource.scheme === 'boxteam-file' && this._isCurrentLoad(loadId, input)) {
  this._viewer?.clear();
  this._objectUrl.clear();
  this._fileSize = undefined;
  this._setMessage(localize('imagePreview.readFailed', "Unable to read image: {0}", error instanceof Error ? error.message : String(error)));
  this._onDidChangeImageInfo.fire();
}
return;
}`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/files/browser/editors/fileEditorInput.ts')) {
      const reference = 'private cachedTextFileModelReference: IReference<ITextFileEditorModel> | undefined = undefined;';
      contents = replaceOnce(contents, reference, `${reference}
private pendingTextFileModelReference: Promise<IReference<ITextFileEditorModel>> | undefined;`);
      const acquire = `if (!this.cachedTextFileModelReference) {
\t\t\t\tthis.cachedTextFileModelReference = await this.textModelService.createModelReference(this.resource) as IReference<ITextFileEditorModel>;
\t\t\t}

\t\t\tconst model = this.cachedTextFileModelReference.object;`;
      // 分屏并发解析共用同一在途引用，只有取得引用的 Promise 写入缓存；关闭时仍由原 input 释放。
      contents = replaceOnce(contents, acquire, `const reference = this.cachedTextFileModelReference ?? await (this.pendingTextFileModelReference ??=
this.textModelService.createModelReference(this.resource).then(reference => {
  this.cachedTextFileModelReference = reference as IReference<ITextFileEditorModel>;
  return this.cachedTextFileModelReference;
}).finally(() => { this.pendingTextFileModelReference = undefined; }));
const model = reference.object;`);
    }
    if (path === join(upstream, 'src/vs/editor/contrib/documentSymbols/browser/outlineModel.ts')) {
      // 旧版本的最后一个消费者取消时，只释放原分析条目，不能删掉后来建立的新版本缓存。
      const cancel = `data.source.cancel();
\t\t\t\tthis._cache.delete(textModel.id);`;
      contents = replaceOnce(contents, cancel, `data.source.cancel();
if (this._cache.peek(textModel.id) === data) this._cache.delete(textModel.id);`);
    }
    if (path === join(upstream, 'src/vs/workbench/services/textfile/common/textEditorService.ts')) {
      contents = replaceOnce(contents, 'const textResourceEditorInput = input as IUntypedFileEditorInput;',
        'const textResourceEditorInput = normalizeReadonlyInput(input as IUntypedFileEditorInput);');
      contents = `import { normalizeReadonlyInput } from ${JSON.stringify(join(root, 'src/readonlyDocuments.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/services/configuration/browser/configuration.ts')) {
      // 默认值／scope／信任变化只重解析已加载正文；真实文件变化仍由原 watcher 更新缓存。
      contents = replaceOnce(contents, `const configurationModel = this.folderConfiguration.reparse({ scopes: this.scopes, skipRestricted: this.isUntrusted() });
\t\tthis.updateCache();
\t\treturn configurationModel;`,
        'return this.folderConfiguration.reparse({ scopes: this.scopes, skipRestricted: this.isUntrusted() });');
    }
    if (path === join(upstream, 'src/vs/workbench/services/configuration/common/configurationCache.ts')) {
      contents = `import { ILogService } from '../../../../platform/log/common/log.js';\n` + contents;
      // 两个原缓存类共享启动时已有的 logger，不引入另一套诊断存储。
      contents = contents.replaceAll('private readonly fileService: IFileService\n',
        'private readonly fileService: IFileService,\n\t\tprivate readonly logService: ILogService\n');
      contents = replaceOnce(contents, 'new CachedConfiguration({ type, key }, this.cacheHome, this.fileService)',
        'new CachedConfiguration({ type, key }, this.cacheHome, this.fileService, this.logService)');
      contents = replaceOnce(contents, `} catch (e) {
\t\t\treturn '';
\t\t}`, `} catch (error) {
\t\t\tif ((error as FileOperationError).fileOperationResult === FileOperationResult.FILE_NOT_FOUND) return '';
\t\t\tthis.logService.error('[ConfigurationCache] Read failed', this.cachedConfigurationFileResource.toString(), error);
\t\t\tthrow error;
\t\t}`);
      const save = `\tasync save(content: string): Promise<void> {
\t\tconst created = await this.createCachedFolder();
\t\tif (created) {
\t\t\tawait this.queue.queue(async () => {
\t\t\t\tawait this.fileService.writeFile(this.cachedConfigurationFileResource, VSBuffer.fromString(content));
\t\t\t});
\t\t}
\t}`;
      // 目录准备和写入共用原条目队列，避免迟到保存越过更新／删除；FileService 已负责幂等递归建目录。
      contents = replaceOnce(contents, save, `\tasync save(content: string): Promise<void> {
\t\tawait this.queue.queue(async () => {
\t\t\tawait this.fileService.createFolder(this.cachedConfigurationFolderResource);
\t\t\tawait this.fileService.writeFile(this.cachedConfigurationFileResource, VSBuffer.fromString(content));
\t\t});
\t}`);
      const createFolder = `\n\tprivate async createCachedFolder(): Promise<boolean> {
\t\tif (await this.fileService.exists(this.cachedConfigurationFolderResource)) {
\t\t\treturn true;
\t\t}
\t\ttry {
\t\t\tawait this.fileService.createFolder(this.cachedConfigurationFolderResource);
\t\t\treturn true;
\t\t} catch (error) {
\t\t\treturn false;
\t\t}
\t}\n`;
      contents = replaceOnce(contents, createFolder, '');
    }
    if (path === join(upstream, 'src/vs/workbench/services/search/common/queryBuilder.ts')) {
      const commonQuery = 'private commonQuery(folderResources: (IWorkspaceFolderData | URI)[] = [], options: ICommonQueryBuilderOptions = {}): ICommonQueryProps<uri> {';
      contents = replaceOnce(contents, commonQuery, `${commonQuery}\noptions = scopeQueryOptions(this.workspaceContextService, folderResources, options);`);
      const queryProps = 'const queryProps: ICommonQueryProps<uri> = {';
      contents = replaceOnce(contents, queryProps, `assertSearchFolders(this.workspaceContextService, folderQueries);\n${queryProps}`);
      // 业务 Provider 按完整 URI 选精确已打开文件，避免原 fsPath 分支重建为其它 authority 的根。
      contents = replaceOnce(contents, 'if (options.onlyOpenEditors) {', 'if (options.onlyOpenEditors && !scopedSearch(this.workspaceContextService)) {');
      contents = `import { scopeQueryOptions, assertSearchFolders, scopedSearch } from ${JSON.stringify(join(root, 'src/search/scope.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/browser/quickaccess.ts')) {
      // 文本、Thread 和其它编辑器共用原 Pane 视图态合同，不限定 Monaco 控件。
      contents = replaceOnce(contents, "import { getIEditor } from '../../editor/browser/editorBrowser.js';\n", '');
      contents = replaceOnce(contents, "import { ICodeEditorViewState, IDiffEditorViewState } from '../../editor/common/editorCommon.js';\n", '');
      contents = replaceOnce(contents, 'state: ICodeEditorViewState | IDiffEditorViewState | undefined;', 'state: object | undefined;');
      contents = replaceOnce(contents, 'getIEditor(activeEditorPane.getControl())?.saveViewState() ?? undefined', 'activeEditorPane.getViewState()');
      // hide 会释放 Provider；异步关闭前先消费本次状态，不能在 await 后读取已 reset 的字段。
      contents = replaceOnce(contents, '\tasync restore(): Promise<void> {\n\t\tif (this.editorViewState) {\n\t\t\tfor (const editor of this.openedTransientEditors) {',
        '\tasync restore(): Promise<void> {\n\t\tconst editorViewState = this.editorViewState;\n\t\tconst openedTransientEditors = [...this.openedTransientEditors];\n\t\tthis.reset();\n\t\tif (editorViewState) {\n\t\t\tfor (const editor of openedTransientEditors) {');
      contents = replaceOnce(contents, '\t\t\tawait this.editorViewState.group.openEditor(this.editorViewState.editor, {\n\t\t\t\tviewState: this.editorViewState.state,',
        '\t\t\tawait editorViewState.group.openEditor(editorViewState.editor, {\n\t\t\t\tviewState: editorViewState.state,');
      contents = replaceOnce(contents, '\n\t\t\tthis.reset();\n\t\t}\n\t}\n\n\treset()', '\n\t\t}\n\t}\n\n\treset()');
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/common/quickAccess.ts')) {
      contents = replaceOnce(contents, 'export interface IQuickAccessOptions {',
        'export interface IQuickAccessOptions {\n/** 仅 pick 显式启用原 QuickPick 多选，show 保持原打开行为。 */\nreadonly canPickMany?: boolean;');
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/common/quickInput.ts')) {
      contents = replaceOnce(contents, "\ttype?: 'item';", "\ttype?: 'item';\n\t/** 诊断项仍可展示和操作，但不计入搜索结果。 */\n\texcludeFromResultCount?: boolean;");
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/browser/quickInputList.ts')) {
      // CountBadge 与 aria-live 共用原 visibleCount，不另建搜索计数状态。
      contents = replaceOnce(contents, 'this._itemElements.filter(e => !e.hidden).length',
        'this._itemElements.filter(e => !e.hidden && !e.item.excludeFromResultCount).length');
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/browser/quickAccess.ts')) {
      contents = replaceOnce(contents, '@IContextKeyService private readonly contextKeyService: IContextKeyService',
        '@IContextKeyService private readonly contextKeyService: IContextKeyService,\n@IEditorService private readonly editors: IEditorService,\n@IEditorGroupsService private readonly groups: IEditorGroupsService');
      // 只选择需要自己的完成回执；同前缀的展示浮层不能替它接受结果。
      contents = replaceOnce(contents, 'if (visibleQuickAccess && descriptor && visibleDescriptor === descriptor) {',
        'if (!pick && visibleQuickAccess && descriptor && visibleDescriptor === descriptor) {');
      contents = replaceOnce(contents, '\t\t// Rewrite the filter value based on certain rules unless disabled', 'options = prepareSearchInvocation(options, this.editors, this.editors.activeEditorPane?.scopedContextKeyService || this.contextKeyService, this.groups.activeGroup.id);\n\t\t// Rewrite the filter value based on certain rules unless disabled');
      const picker = 'const picker = disposables.add(this.quickInputService.createQuickPick({ useSeparators: true }));';
      contents = replaceOnce(contents, picker, `${picker}\nconst canPickMany = pick && options?.canPickMany === true;\npicker.canSelectMany = canPickMany;`);
      contents = replaceOnce(contents, 'const disposables = new DisposableStore();\n\t\tconst picker', 'const disposables = new DisposableStore();\nconst invocation = (options?.providerOptions as SearchInvocationOptions).searchInvocation!;\ndisposables.add(invocation.retain());\n\t\tconst picker');
      contents = replaceOnce(contents, 'let pickPromise: DeferredPromise<IQuickPickItem[]> | undefined = undefined;',
        'let pickPromise: DeferredPromise<IQuickPickItem[]> | undefined = undefined;\nlet didAccept = false;');
      contents = replaceOnce(contents, 'e.veto();\n\t\t\t\tpicker.hide();', 'e.veto();\n\t\t\t\tdidAccept = true;\n\t\t\t\tpicker.hide();');
      // 勾选会提前写 selectedItems，只有明确接受才能将多选结果交给调用方。
      contents = replaceOnce(contents, 'if (picker.selectedItems.length === 0) {',
        'const selectedItems = canPickMany && !didAccept ? [] : picker.selectedItems.slice(0);\nif (selectedItems.length === 0) {');
      contents = replaceOnce(contents, 'pickPromise?.complete(picker.selectedItems.slice(0));', 'pickPromise?.complete(selectedItems);');
      contents = `import { prepareSearchInvocation, type SearchInvocationOptions } from ${JSON.stringify(join(root, 'src/search/target.js'))};\nimport { IEditorService } from ${JSON.stringify(join(root, 'upstream/src/vs/workbench/services/editor/common/editorService.js'))};\nimport { IEditorGroupsService } from ${JSON.stringify(join(root, 'upstream/src/vs/workbench/services/editor/common/editorGroupsService.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/browser/pickerQuickAccess.ts')) {
      contents = replaceOnce(contents, 'runOptions.handleAccept?.(picker.activeItems[0], event.inBackground);',
        'runSearchAction(runOptions, () => runOptions.handleAccept?.(picker.activeItems[0], event.inBackground));');
      contents = replaceOnce(contents, 'item.accept(picker.keyMods, event);', 'runSearchAction(runOptions, () => item.accept!({ ...picker.keyMods }, { ...event }));');
      contents = replaceOnce(contents, 'item.attach!(picker.keyMods, event);', 'runSearchAction(runOptions, () => item.attach!({ ...picker.keyMods }, { ...event }));');
      contents = replaceOnce(contents, 'const result = item.trigger(buttonIndex, picker.keyMods);',
        'const result = runSearchAction(runOptions, () => item.trigger!(buttonIndex, { ...picker.keyMods }));');
      contents = `import { runSearchAction } from ${JSON.stringify(join(root, 'src/search/quickAccessInvocation.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/platform/quickinput/browser/helpQuickAccess.ts')) {
      contents = replaceOnce(contents, 'provide(picker: IQuickPick<IHelpQuickAccessPickItem, { useSeparators: true }>): IDisposable {',
        'provide(picker: IQuickPick<IHelpQuickAccessPickItem, { useSeparators: true }>, _token: CancellationToken, options?: AnythingQuickAccessProviderRunOptions): IDisposable {');
      contents = replaceOnce(contents, 'this.quickInputService.quickAccess.show(item.prefix, { preserveValue: true });',
        'const providerOptions: AnythingQuickAccessProviderRunOptions = { ...options, includeHelp: item.prefix ? options?.includeHelp : false };\nthis.quickInputService.quickAccess.show(item.prefix, { preserveValue: true, providerOptions });');
      contents = replaceOnce(contents, 'this.quickInputService.quickAccess.show(providerDescriptor.prefix, { preserveValue: true });',
        'this.quickInputService.quickAccess.show(providerDescriptor.prefix, { preserveValue: true, providerOptions: options });');
      contents = `import type { CancellationToken } from '../../../base/common/cancellation.js';\nimport type { AnythingQuickAccessProviderRunOptions } from '../common/quickAccess.js';\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/search.contribution.ts')) {
      contents = replaceOnce(contents, 'ctorDescriptor: new SyncDescriptor(SearchView),', 'ctorDescriptor: new SyncDescriptor(ScopedSearchView),');
      contents = replaceOnce(contents, "import { SearchView } from './searchView.js';",
        `import { ScopedSearchView } from ${JSON.stringify(join(root, 'src/search/searchView.js'))};`);
      contents = replaceOnce(contents, 'quickAccessRegistry.registerQuickAccessProvider({', 'quickAccessRegistry.registerQuickAccessProvider(selectTextSearchDescriptor({');
      contents = replaceOnce(contents, '\n});\n\n// Configuration', '\n}));\n\n// Configuration');
      contents = `import { selectTextSearchDescriptor } from ${JSON.stringify(join(root, 'src/search/textQuickAccess.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/searchQuickAccess.contribution.ts')) {
      contents = replaceOnce(contents, 'quickAccessRegistry.registerQuickAccessProvider({\n\tctor: AnythingQuickAccessProvider,',
        'quickAccessRegistry.registerQuickAccessProvider(selectDefaultSearchDescriptor({\n\tctor: AnythingQuickAccessProvider,');
      contents = replaceOnce(contents, '\n});\n\nquickAccessRegistry.registerQuickAccessProvider({\n\tctor: SymbolsQuickAccessProvider,',
        '\n}));\n\nquickAccessRegistry.registerQuickAccessProvider({\n\tctor: SymbolsQuickAccessProvider,');
      contents = replaceOnce(contents, 'quickAccessRegistry.registerQuickAccessProvider({\n\tctor: SymbolsQuickAccessProvider,',
        'quickAccessRegistry.registerQuickAccessProvider(selectSymbolSearchDescriptor({\n\tctor: SymbolsQuickAccessProvider,');
      contents = replaceOnce(contents, "commandId: 'workbench.action.showAllSymbols' }]\n});", "commandId: 'workbench.action.showAllSymbols' }]\n}));");
      contents = `import { selectDefaultSearchDescriptor } from ${JSON.stringify(join(root, 'src/search/quickAccess.js'))};\nimport { selectSymbolSearchDescriptor } from ${JSON.stringify(join(root, 'src/search/symbolsQuickAccess.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/compositePart.ts')) {
      contents = replaceOnce(contents,
        'this.toolBar?.setActions(prepareActions(primaryActions), prepareActions(secondaryActions), menuIds);',
        `// 标题动作刷新会重挂载原筛选框；保留仍存活的输入焦点，已删除的按钮不恢复。
const focused = this.toolBar?.getElement().querySelector<HTMLElement>(':focus');
this.toolBar?.setActions(prepareActions(primaryActions), prepareActions(secondaryActions), menuIds);
if (focused?.isConnected) focused.focus();`);
    }
    if (path === join(upstream, 'src/vs/workbench/browser/parts/views/viewPaneContainer.ts')) {
      contents = replaceOnce(contents, 'return this.instantiationService.createInstance(viewDescriptor.ctorDescriptor.ctor, ...(viewDescriptor.ctorDescriptor.staticArguments || []), options);',
        'return createSearchView(this.instantiationService, viewDescriptor, options);');
      contents = `import { createSearchView } from ${JSON.stringify(join(root, 'src/search/viewFactory.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/searchView.ts')) {
      contents = replaceOnce(contents, '@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,',
        '@IWorkspaceContextService protected readonly contextService: IWorkspaceContextService,');
      contents = replaceOnce(contents, 'private pauseSearching = false;', 'protected pauseSearching = false;');
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/searchTreeModel/searchModel.ts')) {
      const declaration = 'export class SearchModelImpl extends Disposable implements ISearchModel {';
      contents = replaceOnce(contents, declaration, `${declaration}\npublic ownSearchContext(context: IDisposable): void { this._register(context); }`);
      // 只刷新本代文件分支已交付的原队列，仍拒绝原错误；旧代不能提交到新查询。
      contents = replaceOnce(contents, 'const asyncResults = req.asyncResults;', 'const asyncResults = req.asyncResults;\nconst searchTokenSource = this.currentCancelTokenSource;');
      contents = replaceOnce(contents, 'this.onSearchError(e, Date.now() - start, false);', `if (workspaceSearchBranchErrors(e) && this.currentCancelTokenSource === searchTokenSource && !callerToken?.isCancellationRequested) {
  this.onSearchCompleted(undefined, Date.now() - start, searchInstanceID, false);
} else {
  this.onSearchError(e, Date.now() - start, false);
}`);
      // 首次渲染遥测只观察结算；主 asyncResults 仍向调用方传播原拒绝。
      contents = replaceOnce(contents, 'Promise.race([asyncResults, progressEmitterPromise]).finally', 'Promise.race([asyncResults.then(() => undefined, () => undefined), progressEmitterPromise]).finally');
      contents = `import { workspaceSearchBranchErrors } from ${JSON.stringify(join(root, 'src/search/fileProvider.js'))};\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/searchTreeModel/match.ts')) {
      // lcut 允许整词超出长度；有界片段的长前缀不能耗尽额度并隐藏真正命中。
      const before = "const fullBefore = this._oneLinePreviewText.substring(0, this._rangeInPreviewText.startColumn - 1), before = lcut(fullBefore, 26, '…');";
      contents = replaceOnce(contents, before, `const fullBefore = this._oneLinePreviewText.substring(0, this._rangeInPreviewText.startColumn - 1);
let before = lcut(fullBefore, 26, '…');
if (before.length > 26) before = '…' + Array.from(before).slice(-26).join('');`);
    }
    if (path === join(upstream, 'src/vs/workbench/contrib/search/browser/quickTextSearch/textSearchQuickAccess.ts')) {
      contents = replaceOnce(contents, 'private editorSequencer: Sequencer;', 'private editorSequencer: Sequencer;\nprivate searchInvocationOptions?: SearchInvocationOptions;');
      contents = replaceOnce(contents, '\t\tconst disposables = new DisposableStore();', '\t\tthis.searchInvocationOptions = runOptions as SearchInvocationOptions;\n\t\tconst disposables = new DisposableStore();');
      contents = replaceOnce(contents, 'options: { preserveFocus: true, revealIfOpened: true, ignoreError: true, selection: itemMatch.range() }', 'options: { sourceGroup: this.searchInvocationOptions?.searchGroup, preserveFocus: true, revealIfOpened: true, ignoreError: true, selection: itemMatch.range() }');
      contents = replaceOnce(contents, '\t\tconst editorOptions = {', '\t\tthis.searchInvocationOptions?.searchInvocation?.assert();\n\t\tconst editorOptions = {\nsourceGroup: this.searchInvocationOptions?.searchGroup,');
      contents = replaceOnce(contents, '\t\t// this function takes this._searchModel', '\t\tthis.searchInvocationOptions?.searchInvocation?.assert();\n\t\t// this function takes this._searchModel');
      // 子类消费同一次原搜索的消息，不额外发起查询或维护另一份完成状态。
      contents = replaceOnce(contents, 'private currentAsyncSearch: Promise<ISearchComplete>', 'protected currentAsyncSearch: Promise<ISearchComplete>');
      contents = replaceOnce(contents, 'private searchModel: SearchModelImpl;', 'protected searchModel: SearchModelImpl;');
      contents = replaceOnce(contents, 'const MAX_FILES_SHOWN = 30;', 'export const MAX_FILES_SHOWN = 30;');
      contents = replaceOnce(contents, 'private _getPicksFromMatches(matches: ISearchTreeFileMatch[], limit: number,', 'protected _getPicksFromMatches(matches: ISearchTreeFileMatch[], limit = MAX_FILES_SHOWN,');
      // 达到同步文件展示上限时仍消费同一次远端结算，避免丢失失败或警告。
      contents = replaceOnce(contents, `\t\tif (matches.length >= MAX_FILES_SHOWN) {
\t\t\treturn syncResult;
\t\t}`, `if (matches.length >= MAX_FILES_SHOWN) {
  return { picks: syncResult, additionalPicks: allMatches.asyncResults.then(() => []) };
}`);
      // 由原 QueryBuilder 消费用户的 search.useIgnoreFiles，交目标文件 owner 解释规则。
      contents = replaceOnce(contents, '\tdisregardIgnoreFiles: false,\n', '');
      const transfer = `\t\tthis._viewsService.openView(VIEW_ID, false);
\t\tconst viewlet: SearchView | undefined = this._viewsService.getActiveViewWithId(VIEW_ID) as SearchView;
\t\tawait viewlet.replaceSearchModel(this.searchModel, this.currentAsyncSearch);

\t\tthis.searchModel = this._instantiationService.createInstance(SearchModelImpl);
\t\tthis.searchModel.location = SearchModelLocation.QUICK_ACCESS;`;
      contents = replaceOnce(contents, transfer, `const transferredModel = this.searchModel;
this._store.deleteAndLeak(transferredModel);
transferSearchContext(this._contextService, transferredModel);
const asyncSearch = this.currentAsyncSearch;
this.searchModel = this._register(this._instantiationService.createInstance(SearchModelImpl));
this.searchModel.location = SearchModelLocation.QUICK_ACCESS;
let viewlet: SearchView;
try {
  const view = await this._viewsService.openView<SearchView>(VIEW_ID, false);
  if (!view) throw new Error('原搜索视图不可用');
  viewlet = view;
  await viewlet.replaceSearchModel(transferredModel, asyncSearch);
} catch (error) {
  transferredModel.dispose();
  throw error;
}`);
      contents = `import type { SearchInvocationOptions } from ${JSON.stringify(join(root, 'src/search/target.js'))};\nimport { transferSearchContext } from ${JSON.stringify(join(root, 'src/search/scope.js'))};\n` + contents;
    }
    contents = transformOutline(root, path, contents, replaceOnce);
    if (path === join(upstream, 'src/vs/workbench/contrib/themes/browser/themes.contribution.ts')) {
      // 原 picker 承担一次操作的通知；恢复仍交原主题服务，不交全局未处理异常出口。
      contents = replaceOnce(contents,
        '@IInstantiationService private readonly instantiationService: IInstantiationService\n',
        '@IInstantiationService private readonly instantiationService: IInstantiationService,\n\t\t@INotificationService private readonly notificationService: INotificationService\n');
      contents = replaceOnce(contents,
        'onUnexpectedError(err);\n\t\t\t\t\t\tthis.setTheme(currentTheme, undefined);',
        'this.notificationService.error(failureMessage(err));\n\t\t\t\t\t\tthis.setTheme(currentTheme, undefined);');
      contents = `import { failureMessage } from '@boxteam/plugin-sdk/failures';\n` + contents;
    }
    if (path === join(upstream, 'src/vs/workbench/services/themes/common/colorThemeData.ts')) {
      // 现代标签栏按显式覆盖识别配色，运行态 overlay 与原自定义颜色使用同一优先级。
      contents = replaceOnce(contents,
        'public getColorCustomization(colorId: ColorIdentifier): Color | undefined {\n\t\tconst customColor = this.customColorMap[colorId];',
        'public getColorCustomization(colorId: ColorIdentifier): Color | undefined {\n\t\tconst customColor = this.transientColorMap?.[colorId] ?? this.customColorMap[colorId];');
    }
    if (path === join(upstream, 'src/vs/workbench/services/themes/browser/workbenchThemeService.ts')) {
      // 保留原生预览／默认恢复，只修复加载失败的原因交付。
      contents = replaceOnce(contents, 'themeData.location?.toString(), error.message));', 'themeData.location?.toString(), failureMessage(error)), { cause: error });');
      contents = replaceOnce(contents,
        "this.logService.info('Unable to reload {0}: {1}', this.currentColorTheme.location?.toString());",
        "this.logService.error('Unable to reload {0}: {1}', this.currentColorTheme.location?.toString(), failureMessage(error));");
      contents = `import { failureMessage } from '@boxteam/plugin-sdk/failures';\n` + contents;
    }
    contents = transformMcp(root, path, contents, replaceOnce);
    contents = transformSearchEditor(root, path, contents, replaceOnce);
    contents = transformSearchModel(root, path, contents, replaceOnce);
    contents = transformFind(root, path, contents, replaceOnce);
    return transformNlsCalls(upstream, path, contents, nlsMessages);
  };
}

export function buildSourcePlugin(root, transformSource) {
  return {
    name: 'upstream-build-configuration',
    setup(builder) {
      builder.onResolve({ filter: /\.css\?text$/ }, ({ path, resolveDir }) => ({ path: resolve(resolveDir, path.slice(0, -5)), namespace: 'session-stylesheet' }));
      builder.onLoad({ filter: /.*/, namespace: 'session-stylesheet' }, async ({ path }) => ({ contents: await readFile(path, 'utf8'), loader: 'text' }));
      builder.onResolve({ filter: /^\.\/codicon\.ttf$/ }, () => ({ path: join(root, 'node_modules/@vscode/codicons/dist/codicon.ttf') }));
      // 产品品牌替换只发生在资源解析阶段，保留上游图标与样式原件。
      builder.onResolve({ filter: /(^|\/)(?:code-icon|letterpress-(?:light|dark|hcLight|hcDark))\.svg$/ }, () => ({ path: resolve(root, '../../../resources/branding/icon.png') }));
      builder.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
        if (path.endsWith('.d.ts')) return;
        const source = await readFile(path, 'utf8');
        const contents = await transformSource(path, source);
        if (contents !== source) return { contents, loader: 'ts' };
      });
      builder.onResolve({ filter: /node_modules\// }, ({ path }) => ({ path: join(root, 'node_modules', path.split('node_modules/').at(-1)) }));
    },
  };
}
