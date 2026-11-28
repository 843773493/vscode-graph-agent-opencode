import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { testControl } from '../../../support/e2e_control/browser_client.mjs';
import { previewComposerFrame } from './composer_frame.mjs';

const input = JSON.parse(process.env.BOXTEAM_THEME_UI_FIXTURE);
const result = { phase: 'initialization', pageErrors: [], samples: [], responses: [], settingsEdits: [] };
const inventoryReads = [], observations = [];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, headless: true });
let page, root;
const choose = async enabled => {
  await page.waitForFunction(() => !!globalThis.workbench?.commands);
  await page.evaluate(() => { globalThis.themeSelectionTask = globalThis.workbench.commands.executeCommand('boxteam.appearance.selectPluginTheme'); });
  const picker = page.locator('.quick-input-widget');
  await expect(picker).toBeVisible();
  if (enabled) await expect(picker.locator('.quick-input-list .monaco-list-row').filter({ hasText: '雪山湖泊 · Alpine Lake' })).toHaveCount(1);
  await picker.locator('.quick-input-list .monaco-list-row').filter({ hasText: enabled ? '雪山湖泊 · Alpine Lake' : /关闭插件主题|Disable Plugin Theme/ }).click();
  await expect(picker).toBeHidden();
  await page.evaluate(async () => { await globalThis.themeSelectionTask; });
};
const state = () => root.evaluate(node => ({ background: getComputedStyle(node).backgroundImage,
  sidebar: getComputedStyle(node).getPropertyValue('--vscode-sideBar-background'),
  chat: getComputedStyle(node).getPropertyValue('--vscode-boxteam-chat-requestForeground'),
  chatShadow: getComputedStyle(node).getPropertyValue('--vscode-boxteam-chat-textShadow'),
  sidebarSlotBackground: getComputedStyle(node.querySelector('.part.sidebar').parentElement).backgroundColor,
  sidebarSlotBlur: getComputedStyle(node.querySelector('.part.sidebar').parentElement).backdropFilter,
  sidebarSlotTint: getComputedStyle(node.querySelector('.part.sidebar').parentElement).backgroundImage,
  materials: Object.fromEntries(['sidebar', 'chrome', 'composer', 'chatBubble', 'dialog'].map(role => [role,
    ['filter', 'tint', 'mask', 'mask-right'].map(key => getComputedStyle(node).getPropertyValue(`--boxteam-theme-${role}-${key}`))])),
  materialLayerCount: node.querySelectorAll('.boxteam-theme-corner-material').length,
  tabBackground: getComputedStyle(node.querySelector('.part.editor .tab.active > .tab-fill')).backgroundColor,
  chromeBlur: getComputedStyle(node.querySelector('.part.titlebar')).backdropFilter }));
try {
  page = await browser.newPage({ viewport: { width: 1268, height: 794 }, deviceScaleFactor: 1.25 });
  root = page.locator('.monaco-workbench');
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => result.pageErrors.push(error.message));
  page.on('response', response => {
    if (new URL(response.url()).pathname.includes('/theme-packages/')) {
      result.responses.push({ url: response.url(), status: response.status(), requestId: response.headers()['x-request-id'] });
    }
  });
  page.on('requestfinished', request => {
    if (new URL(request.url()).pathname !== '/api/gateway/service-plugins/inventory') return;
    observations.push((async () => {
      const response = await request.response();
      const body = await response.body();
      const payload = JSON.parse(body.toString());
      inventoryReads.push({ elapsedMs: request.timing().responseEnd, bytes: body.length, status: response.status(),
        requestedGatewayId: JSON.parse(request.postData()).gateway_id,
        packageIds: payload.data.packages.map(item => item.manifest.package_id),
        requestId: payload.request_id, headerRequestId: response.headers()['x-request-id'] });
    })());
  });
  await page.goto(input.baseUrl, { waitUntil: 'domcontentloaded' });
  // 冷启动先等待已有还原标记，再检查壳可见；不把通用 locator 的 5s 默认值当启动性能预算。
  const startupStarted = performance.now();
  await page.waitForFunction(() => performance.getEntriesByName('code/didRestoreEditors', 'mark').length > 0);
  await expect(root).toBeVisible();
  result.startupMs = performance.now() - startupStarted;
  await page.waitForFunction(() => !!globalThis.workbench?.commands);
  const created = await page.evaluate(async () => {
    const credential = await (await fetch('/api/gateway/auth/local-credential')).json();
    const auth = { 'X-Local-Token': credential.data.token, 'Content-Type': 'application/json' };
    const workspaces = await (await fetch('/api/gateway/workspaces', { headers: auth })).json();
    const owner = workspaces.data.active_workspace;
    const response = await fetch('/api/v1/sessions', { method: 'POST', headers: { ...auth,
      'X-BoxTeam-Target-Gateway-Id': owner.gateway_id, 'X-BoxTeam-Workspace-Id': owner.workspace_id },
      body: JSON.stringify({ title: '雪山湖泊主题预览', agent_id: 'default' }) });
    return { status: response.status, body: await response.json(), requestId: response.headers.get('X-Request-ID'), owner };
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.equal(created.body.request_id, created.requestId);
  result.sessionId = created.body.data.session_id;
  await page.evaluate(() => globalThis.workbench.commands.executeCommand('boxteam.sessions.refresh'));
  // 外观验收经原生资源入口打开固定标签，不依赖导航树刷新与点击之间的时序。
  await page.evaluate(async ({ owner, sessionId }) => {
    const credential = await (await fetch('/api/gateway/auth/local-credential')).json();
    const response = await fetch(`/api/v1/sessions/${sessionId}/main-thread`, { headers: {
      'X-Local-Token': credential.data.token, 'X-BoxTeam-Target-Gateway-Id': owner.gateway_id,
      'X-BoxTeam-Workspace-Id': owner.workspace_id } });
    const body = await response.json();
    if (!response.ok || body.request_id !== response.headers.get('X-Request-ID')) throw new Error(JSON.stringify(body));
    const uri = `boxteam-thread://${owner.gateway_id}/${owner.workspace_id}/${sessionId}/${body.data.thread_id}`;
    await globalThis.workbench.commands.executeCommand('_workbench.open', uri, [undefined, { pinned: true }]);
  }, { owner: created.owner, sessionId: result.sessionId });
  await expect(page.locator('.new-chat-input-area')).toBeVisible();
  // 完整页面初始化完成后取得原配色，避免将启动占位色当作恢复基准。
  const initial = result.initial = await state();
  await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
  assert.equal(initial.materialLayerCount, 0, '内置主题在用户选择前不应生效');
  const saveAppearance = async update => {
    await page.evaluate(async () => { await globalThis.workbench.commands.executeCommand('workbench.action.openSettingsJson'); });
    const editor = page.locator('.editor-group-container.active .monaco-editor:visible').last();
    await editor.locator('.view-lines').click();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('waiting-for-settings-copy'));
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('waiting-for-settings-copy');
    const original = await page.evaluate(() => navigator.clipboard.readText());
    const current = parseJsonc(original)['boxteam.appearance'] ?? {};
    const marker = `theme-settings-edit-${result.settingsEdits.length + 1}`;
    const edited = applyEdits(original, modify(original, ['boxteam.appearance'], update(current), {})) + `\n// ${marker}\n`;
    const evidence = { original, edited };
    result.settingsEdits.push(evidence);
    // 走原生粘贴，避免合成键入触发 JSON 编辑器的自动补括号。
    await page.evaluate(value => navigator.clipboard.writeText(value), edited);
    await page.keyboard.press('ControlOrMeta+V');
    await expect(editor.locator('.view-lines')).toContainText(marker);
    await page.evaluate(() => navigator.clipboard.writeText('waiting-for-settings-copy'));
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('waiting-for-settings-copy');
    evidence.actual = await page.evaluate(() => navigator.clipboard.readText());
    const errors = [];
    parseJsonc(evidence.actual, errors);
    assert.deepEqual(errors, [], JSON.stringify(evidence));
    assert.deepEqual(parseJsonc(evidence.actual), parseJsonc(edited));
    await page.evaluate(async () => { await globalThis.workbench.commands.executeCommand('workbench.action.files.save'); });
    await page.evaluate(async () => { await globalThis.workbench.commands.executeCommand('workbench.action.closeActiveEditor'); });
  };
  result.phase = 'select';
  await choose(true);
  await expect(root).toHaveClass(/boxteam-plugin-theme/);
  const active = await state();
  assert(active.background.includes('/theme-packages/' + input.gatewayId + '/'));
  await expect(root).toHaveCSS('background-position', '50% 50%, 0% 50%');
  assert.notEqual(active.sidebar, initial.sidebar);
  assert(active.chat.includes('102a39') || active.chat.includes('16, 42, 57'));
  await expect(root.locator(':scope > .monaco-grid-view')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  result.phase = 'real-message-surfaces';
  const thread = page.locator(`section.boxteam-thread[data-session-id="${result.sessionId}"]`);
  const replies = ['你好，雪山湖泊主题已准备好。', '输入区与消息分别使用独立表面，背景保持连续。', '好的，保留通透感，同时保证文字清晰。'];
  await testControl({ action: 'plan_chat', session_id: result.sessionId, thread_id: await thread.getAttribute('data-thread-id'),
    model: 'theme-preview', url: input.modelUrl, responses: replies.map((text, index) => ({ response_id: `theme-preview-${index}`,
      deltas: [{ role: 'assistant', content: text }], finish_reason: 'stop' })) });
  for (const [index, text] of ['你好，看看这套主题。', '输入区和消息要清楚。', '保留通透感。'].entries()) {
    await thread.getByTestId('composer-input').fill(text);
    await thread.getByTestId('composer-send').click();
    await expect(thread.locator('.chat-response-bubble').filter({ hasText: replies[index] })).toBeVisible({ timeout: 60000 });
    await expect(thread.locator('#interruptButton')).toBeHidden({ timeout: 60000 });
  }
  await expect(thread.locator('.chat-user-bubble').first()).toHaveCSS('border-radius', '20px');
  await expect(thread.locator('.chat-response-bubble').first()).toHaveCSS('color', 'rgb(16, 42, 57)');
  await expect(page.locator('.part.titlebar')).toHaveCSS('backdrop-filter', 'blur(3px) saturate(1.1)');
  const sidebarSlot = page.locator('.split-view-view').filter({ has: page.locator(':scope > .part.sidebar') });
  await expect(sidebarSlot).toHaveCSS('backdrop-filter', 'none');
  await expect(sidebarSlot).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(sidebarSlot).toHaveCSS('background-image', 'none');
  const material = page.locator('.boxteam-theme-corner-material.primary');
  await expect(material).toHaveCSS('backdrop-filter', 'blur(16px) saturate(1.1)');
  await expect(material).toHaveCSS('mask-image', /data:image\/svg\+xml/);
  await expect(material).toHaveCSS('mask-size', '100% 100%');
  await expect(material).toHaveCSS('mask-mode', 'luminance');
  const appliedMask = await material.evaluate(node => getComputedStyle(node).mask);
  await expect(material).toHaveCSS('background-image', /linear-gradient\(.*0%.*50%.*100%\)/);
  await expect(page.locator('.part.sidebar')).toHaveCSS('backdrop-filter', 'none');
  await expect(page.locator('.part.sidebar')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.part.sidebar')).toHaveCSS('background-image', 'none');
  await expect(page.locator('.native-session-navigation .agent-sessions-panel')).toHaveCSS('backdrop-filter', 'none');
  await expect(page.locator('.native-session-navigation .agent-sessions-panel')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.part.sidebar .pane').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.part.activitybar')).toHaveCSS('background-image', 'none');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'blur(3px) saturate(1.2)');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('background-image', /linear-gradient\(.*0%.*50%.*100%\)/);
  await expect(thread.locator('.chat-response-bubble').first()).toHaveCSS('background-image', /linear-gradient\(.*0%.*50%.*100%\)/);
  await expect(thread).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(thread.locator('.chat-thinking-toggle').first()).toHaveCSS('text-shadow', 'rgb(8, 36, 43) 0px 1px 2px');
  await expect(page.locator('.part.editor .editor-group-container > .title > .tabs-and-actions-container')).toHaveCSS('background-color', 'rgba(16, 54, 73, 0.13)');
  await expect(page.locator('.part.editor .tab.active > .tab-fill')).toHaveCSS('background-color', 'rgba(199, 234, 255, 0.53)');
  result.workbenchClasses = await root.getAttribute('class');
  result.surfaces = await page.locator('.part.sidebar, .part.titlebar, .part.activitybar, .activitybar .action-item.checked .active-item-indicator, .new-chat-input-area').evaluateAll(nodes => nodes.map(node => ({
    className: node.className, background: getComputedStyle(node).backgroundColor, tint: getComputedStyle(node).backgroundImage, blur: getComputedStyle(node).backdropFilter,
  })));
  result.sidebarLayers = await page.locator('.part.sidebar, .part.sidebar *').evaluateAll(nodes => nodes.filter(element => {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return box.width > 80 && box.height > 30 && (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backdropFilter !== 'none');
  }).map(element => ({ className: element.className, background: getComputedStyle(element).backgroundColor, blur: getComputedStyle(element).backdropFilter })));
  // 只在隔离实例中拖动原生分隔线取景，主题自身不改用户布局。
  const sidebar = await page.locator('.part.sidebar').boundingBox();
  assert(sidebar);
  let resizedSash;
  for (const sash of await page.locator('.monaco-sash.vertical:visible').all()) {
    const bounds = await sash.boundingBox();
    if (!bounds || bounds.height < 200 || Math.abs(bounds.x + bounds.width / 2 - sidebar.x - sidebar.width) > 8) continue;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(252, bounds.y + bounds.height / 2, { steps: 8 });
    await page.mouse.up();
    resizedSash = sash;
    break;
  }
  assert(resizedSash, '必须通过原生分隔条调整侧栏');
  const sashHighlight = () => resizedSash.evaluate(node => getComputedStyle(node, '::before').backgroundColor);
  await expect.poll(sashHighlight).not.toBe('rgba(0, 0, 0, 0)');
  result.sashAfterDrag = await sashHighlight();
  await page.screenshot({ path: path.join(input.artifacts, 'sidebar-sash-hover.png') });
  // 截取正常外观前移开鼠标，保留原生拖拽高亮，并等待其渐隐完成。
  await page.mouse.move(page.viewportSize().width - 20, page.viewportSize().height / 2);
  await expect(resizedSash).not.toHaveClass(/\b(?:hover|active)\b/);
  await expect.poll(sashHighlight).toBe('rgba(0, 0, 0, 0)');
  result.sashAtRest = await sashHighlight();
  const resizedSidebar = await page.locator('.part.sidebar').boundingBox();
  assert(resizedSidebar && resizedSidebar.width !== sidebar.width, JSON.stringify({ sidebar, resizedSidebar }));
  const materialBounds = result.cornerMaterialBounds = await material.boundingBox();
  assert(materialBounds && Math.abs(materialBounds.x + materialBounds.width - resizedSidebar.x - resizedSidebar.width) < 1,
    JSON.stringify({ materialBounds, resizedSidebar }));
  result.materialLayers = await page.locator('.boxteam-theme-corner-material').evaluateAll(nodes => nodes.map(node => ({
    className: node.className, bounds: node.getBoundingClientRect().toJSON(),
    styles: Object.fromEntries(['mask-image', 'mask-size', 'mask-mode', 'mask-composite', 'backdrop-filter', 'background-image'].map(key => [key, getComputedStyle(node).getPropertyValue(key)])),
  })));
  result.materialSlots = await page.locator('.part.sidebar, .part.activitybar, .part.editor').evaluateAll(nodes => nodes.map(node => ({
    part: node.className, slot: node.parentElement.className,
    partBounds: node.getBoundingClientRect().toJSON(), slotBounds: node.parentElement.getBoundingClientRect().toJSON(),
    partBackground: getComputedStyle(node).backgroundColor, slotBackground: getComputedStyle(node.parentElement).backgroundColor,
    partTint: getComputedStyle(node).backgroundImage, slotTint: getComputedStyle(node.parentElement).backgroundImage,
    partBlur: getComputedStyle(node).backdropFilter, slotBlur: getComputedStyle(node.parentElement).backdropFilter,
    partShadow: getComputedStyle(node).boxShadow,
  })));
  result.screenshotViewport = page.viewportSize();
  await page.screenshot({ path: path.join(input.artifacts, 'alpine-lake-workbench.png') });
  await page.setViewportSize({ width: 820, height: 650 });
  await expect(thread.getByTestId('composer-send')).toBeVisible();
  const composerBounds = await thread.locator('.new-chat-input-area').boundingBox();
  const threadBounds = await thread.boundingBox();
  assert(composerBounds && threadBounds && composerBounds.width <= threadBounds.width);
  await page.screenshot({ path: path.join(input.artifacts, 'alpine-lake-narrow.png') });
  await page.setViewportSize({ width: 1268, height: 794 });
  result.phase = 'corner-material-blur';
  await saveAppearance(current => ({ ...current, overrides: { surfaces: { sidebar: { blur: 0 } } } }));
  await expect(material).toHaveCSS('backdrop-filter', 'blur(0px) saturate(1.1)');
  await page.screenshot({ path: path.join(input.artifacts, 'corner-material-no-blur.png') });
  result.phase = 'corner-material-transparency';
  const clearTint = { top: '#00000000', middle: '#00000000', bottom: '#00000000' };
  await saveAppearance(current => ({ ...current, overrides: { surfaces: {
    sidebar: { fade: 'none', blur: 0, saturation: 100, tint: clearTint },
    chrome: { blur: 0, saturation: 100, tint: clearTint },
  } } }));
  await expect(page.locator('.boxteam-theme-corner-material')).toHaveCount(0);
  await page.screenshot({ path: path.join(input.artifacts, 'corner-material-transparent.png') });
  await saveAppearance(current => ({ ...current, overrides: {} }));
  await expect(page.locator('.boxteam-theme-corner-material')).toHaveCount(2);
  result.phase = 'user-overrides';
  await saveAppearance(current => ({ ...current, overrides: { colors: { 'sideBar.background': '#003344e0' },
    surfaces: { composer: { radius: 4, saturation: 0, tint: { middle: '#ffffff00' } } } } }));
  await expect.poll(() => root.evaluate(node => getComputedStyle(node).getPropertyValue('--boxteam-theme-composer-radius'))).toBe('4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'blur(3px) saturate(0)');
  await expect.poll(() => root.evaluate(node => getComputedStyle(node).getPropertyValue('--boxteam-theme-composer-tint')))
    .toBe('linear-gradient(180deg, #eef8f018 0%, #ffffff00 50%, #cee8de14 100%)');
  await saveAppearance(current => ({ ...current, overrides: { ...current.overrides, surfaces: { composer: { radius: 4 } } } }));
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'blur(3px) saturate(1.2)');
  await saveAppearance(current => ({ ...current, overrides: { ...current.overrides, background: { image: '' } } }));
  await expect.poll(async () => (await state()).background.includes('url(')).toBe(false);
  const missingUrl = new URL('/api/gateway/ui-assets/' + '0'.repeat(64), input.baseUrl).href;
  const missingResponse = page.waitForResponse(response => response.url() === missingUrl);
  await saveAppearance(current => ({ ...current, overrides: { ...current.overrides, background: { image: missingUrl } } }));
  const failure = await missingResponse;
  assert.equal(failure.status(), 404);
  assert.equal((await failure.json()).request_id, failure.headers()['x-request-id']);
  await expect(page.locator('.notifications-toasts')).toContainText(/背景图加载失败|Background image/);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'none');
  await saveAppearance(current => ({ ...current, overrides: { ...current.overrides, background: { image: '' } } }));
  await choose(false);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'none');
  assert((await state()).sidebar.includes('003344') || (await state()).sidebar.includes('0, 51, 68'));
  await saveAppearance(current => ({ ...current, overrides: {} }));
  await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
  await choose(true);
  result.phase = 'cancel';
  await page.evaluate(() => { globalThis.themeSelectionTask = globalThis.workbench.commands.executeCommand('boxteam.appearance.selectPluginTheme'); });
  await expect(page.locator('.quick-input-widget')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(async () => { await globalThis.themeSelectionTask; });
  await expect(root).toHaveClass(/boxteam-plugin-theme/);
  result.phase = 'reload';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(root).toHaveClass(/boxteam-plugin-theme/);
  result.phase = 'toggle';
  for (let index = 0; index < 10; index++) {
    for (const enabled of [false, true]) {
      const started = performance.now();
      await choose(enabled);
      if (enabled) await expect(root).toHaveClass(/boxteam-plugin-theme/);
      else await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      result.samples.push({ enabled, elapsedMs: performance.now() - started });
    }
  }
  await choose(false);
  await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
  await expect(page.locator('.composer-ornament').first()).toBeHidden();
  const restored = result.restored = await state();
  assert.deepEqual(restored, initial);
  await page.screenshot({ path: path.join(input.artifacts, 'native-theme-restored.png') });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(root).toBeVisible();
  await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
  result.phase = 'gateway-identity';
  await choose(true);
  await saveAppearance(current => ({ ...current, theme: { ...current.theme, gateway_id: 'other-gateway' } }));
  await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
  await expect(page.locator('.notifications-toasts')).toContainText(/Gateway|网关/);
  result.phase = 'late-image';
  await choose(true);
  const pattern = '**/theme-packages/**/background';
  let releaseImage;
  const barrier = new Promise(resolve => { releaseImage = resolve; });
  const delay = async route => { await barrier; await route.continue(); };
  await page.route(pattern, delay);
  try {
    const pending = page.waitForRequest(request => request.url().includes('/theme-packages/'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await pending;
    await page.waitForFunction(() => !!globalThis.workbench?.commands);
    await choose(false);
    const responseReady = page.waitForResponse(response => response.url().includes('/theme-packages/'));
    releaseImage();
    await (await responseReady).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
    assert.deepEqual(await state(), initial);
    result.lateImageIgnored = true;
  } finally { releaseImage(); await page.unroute(pattern, delay); }
  const ordered = result.samples.map(sample => sample.elapsedMs).sort((a, b) => a - b);
  result.timing = { count: ordered.length, p95Ms: ordered[Math.ceil(ordered.length * 0.95) - 1], maxMs: ordered.at(-1) };
  await Promise.all(observations);
  result.inventoryReads = inventoryReads;
  const warm = inventoryReads.slice(1).map(sample => sample.elapsedMs).sort((a, b) => a - b);
  result.inventoryTiming = { firstMs: inventoryReads[0].elapsedMs, count: warm.length, p50Ms: warm[Math.ceil(warm.length * 0.5) - 1],
    p95Ms: warm[Math.ceil(warm.length * 0.95) - 1], maxMs: warm.at(-1) };
  assert(warm.length >= 20);
  assert(inventoryReads.every(sample => sample.status === 200 && sample.requestedGatewayId === input.gatewayId
    && sample.packageIds.includes('boxteam.alpine-lake')
    && sample.requestId && sample.requestId === sample.headerRequestId && sample.bytes <= 512 * 1024));
  assert(result.inventoryTiming.firstMs <= 3000 && result.inventoryTiming.p95Ms <= 500 && result.inventoryTiming.maxMs <= 1500);
  const idleCount = observations.length;
  // 观察主题入口空闲一秒，不以进程超时代替业务交互预算。
  await page.waitForTimeout(1000);
  assert.equal(observations.length, idleCount);
  result.idleObservationMs = 1000;
  assert(result.responses.every(response => response.status === 200 && response.requestId));
  assert.deepEqual(result.pageErrors, []);
  // 从真实材质层读取已发布的蒙版，再单独栅格化，核对归一化强度及半区接缝。
  const maskPage = await browser.newPage({ viewport: { width: 250, height: 731 }, deviceScaleFactor: 1 });
  await maskPage.setContent('<style>html,body{margin:0;width:100%;height:100%;background:#000}div{width:100%;height:100%;background:#fff}</style><div></div>');
  await maskPage.locator('div').evaluate((node, mask) => { node.style.mask = mask; }, appliedMask);
  await maskPage.screenshot({ path: path.join(input.artifacts, 'sidebar-applied-mask.png') });
  await maskPage.close();
  result.phase = 'composer-frame-preview';
  await choose(true);
  result.composerFrame = await previewComposerFrame({ page, artifacts: input.artifacts, sessionId: result.sessionId, modelUrl: input.modelUrl });
  await choose(false);
  await expect(page.locator('.composer-ornament').first()).toBeHidden();
  assert.deepEqual(result.pageErrors, []);
  result.phase = 'plugin-list-theme-actions';
  await page.evaluate(() => globalThis.workbench.commands.executeCommand('workbench.view.extensions'));
  const pluginsView = page.locator('.service-plugin-packages-view');
  await pluginsView.getByRole('combobox', { name: /插件管理范围|Plugin Management Scope/, exact: true }).selectOption({ label: '当前 Gateway' });
  const themeRow = pluginsView.locator('[data-package-id="boxteam.alpine-lake"][data-plugin-id="alpine-lake"]');
  await expect(themeRow.locator('[data-plugin-runtime-value]')).toHaveText(/未选用主题|Theme Not Selected/, { timeout: 15000 });
  await themeRow.getByRole('button', { name: /管理 雪山湖泊|Manage 雪山湖泊/ }).click();
  // 原生菜单在显示后 100ms 才接通 mouseup，按下并保持到该防误触窗口结束。
  await page.getByRole('menuitem', { name: /应用主题：|Apply Theme:/ }).click({ delay: 160 });
  await expect(root).toHaveClass(/boxteam-theme-composer-ornament/);
  await expect(themeRow.locator('[data-plugin-runtime-value]')).toHaveText(/当前主题|Current Theme/);
  await page.screenshot({ path: path.join(input.artifacts, 'theme-applied-from-plugin-list.png') });
  const packageSection = themeRow.locator('xpath=ancestor::section[contains(@class,"service-plugin-package")]');
  await packageSection.locator('h3').getByRole('button').click();
  await expect(page.getByRole('menuitem', { name: /全部启用|全部停用|Enable All|Disable All/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // 另一个独立客户端不继承本窗口的 profile 主题选择。
  const independent = await browser.newPage();
  try {
    await independent.goto(input.baseUrl, { waitUntil: 'domcontentloaded' });
    await independent.waitForFunction(() => performance.getEntriesByName('code/didRestoreEditors', 'mark').length > 0);
    await expect(independent.locator('.monaco-workbench')).not.toHaveClass(/boxteam-plugin-theme/);
    await page.keyboard.press('Escape');
    await themeRow.locator('.name').dblclick();
    const details = page.locator('.service-plugin-editor[data-package-id="boxteam.alpine-lake"]');
    await expect(details.locator('[data-plugin-runtime-value]')).toHaveText(/当前主题|Current Theme/);
    await details.getByRole('button', { name: /关闭插件主题|Disable Plugin Theme/ }).click();
    await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
    await expect(themeRow.locator('[data-plugin-runtime-value]')).toHaveText(/未选用主题|Theme Not Selected/);
    await details.getByRole('button', { name: /应用主题：|Apply Theme:/ }).click();
    await expect(root).toHaveClass(/boxteam-theme-composer-ornament/);
    await expect(themeRow.locator('[data-plugin-runtime-value]')).toHaveText(/当前主题|Current Theme/);
    await expect(independent.locator('.monaco-workbench')).not.toHaveClass(/boxteam-plugin-theme/);
    await themeRow.getByRole('button', { name: /管理 雪山湖泊|Manage 雪山湖泊/ }).click();
    await page.getByRole('menuitem', { name: /关闭插件主题|Disable Plugin Theme/ }).click({ delay: 160 });
    await expect(root).not.toHaveClass(/boxteam-plugin-theme/);
    await expect(details.locator('[data-plugin-runtime-value]')).toHaveText(/未选用主题|Theme Not Selected/);
    result.pluginEntryActions = { listApply: true, detailsCloseAndApply: true, listClose: true, independentProfile: true };
  } finally { await independent.close(); }
  result.phase = 'profile-upgrade';
  await page.getByRole('tab', { name: /雪山湖泊主题预览/ }).click();
  await choose(true);
  await saveAppearance(current => ({ ...current, theme: { ...current.theme, package_version: '1.0.9' },
    overrides: { surfaces: { composer: { radius: 7, tint: { middle: '#ffffff00' } } } } }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(root).toHaveClass(/boxteam-plugin-theme/);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '7px');
  await saveAppearance(current => {
    assert(!Object.hasOwn(current.theme, 'package_version'));
    result.upgradedProfile = current;
    return current;
  });
  await saveAppearance(current => ({ ...current, theme: { ...current.theme, gateway_id: 'other-gateway' } }));
  await expect(root).not.toHaveClass(/boxteam-theme-composer-ornament/);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '7px');
  await saveAppearance(current => ({ ...current, theme: { ...current.theme, gateway_id: input.gatewayId } }));
  await expect(root).toHaveClass(/boxteam-theme-composer-ornament/);
  const install = async update => page.evaluate(async ({ update, gatewayId }) => {
    const token = (await (await fetch('/api/gateway/auth/local-credential')).json()).data.token;
    const headers = { 'Content-Type': 'application/json', 'X-Local-Token': token };
    const operation_id = 'theme-upgrade-' + crypto.randomUUID();
    const post = async (path, payload) => {
      const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok || body.code !== 0 || body.request_id !== response.headers.get('X-Request-ID')) throw new Error(JSON.stringify(body));
      return body.data;
    };
    let operation = await post('/api/gateway/service-plugins/install', { gateway_id: gatewayId, operation_id, path: update.path });
    const deadline = performance.now() + 30000;
    while (['pending', 'running'].includes(operation.status) && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
      operation = await post('/api/gateway/service-plugins/install-operation', { gateway_id: gatewayId, operation_id });
    }
    if (operation.status !== 'succeeded') throw new Error(JSON.stringify(operation));
    return operation;
  }, { update, gatewayId: input.gatewayId });
  result.phase = 'installed-theme-update';
  result.updatedInstallation = await install(input.updates[0]);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'blur(6px) saturate(1.2)');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '7px');
  await expect.poll(() => root.evaluate(node => getComputedStyle(node).getPropertyValue('--boxteam-theme-composer-tint')))
    .toContain('#ffffff00 50%');
  const resourceVersions = await root.evaluate(node => ['--bt-background-image', '--boxteam-theme-composer-ornament-center',
    '--boxteam-theme-composer-ornament-cap', '--boxteam-theme-composer-ornament-body', '--boxteam-theme-composer-ornament-corner',
    '--boxteam-theme-composer-ornament-edging'].map(key => getComputedStyle(node).getPropertyValue(key)));
  assert(resourceVersions.every(value => value.includes('/' + input.updates[0].version + '/')), JSON.stringify(resourceVersions));
  await choose(true);
  await page.screenshot({ path: path.join(input.artifacts, 'theme-installed-update.png') });
  result.phase = 'removed-theme-no-old-version-fallback';
  result.removedInstallation = await install(input.updates[1]);
  await expect(root).not.toHaveClass(/boxteam-theme-composer-ornament/);
  await expect(page.locator('.notifications-toasts')).toContainText(/不可用|unavailable/);
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '7px');
  await expect.poll(() => state().then(value => value.background.includes('/theme-packages/'))).toBe(false);
  await page.evaluate(() => { globalThis.themeSelectionTask = globalThis.workbench.commands.executeCommand('boxteam.appearance.selectPluginTheme'); });
  const remainingThemes = page.locator('.quick-input-widget');
  await expect(remainingThemes).toBeVisible();
  await expect(remainingThemes.locator('.quick-input-list').getByText('雪山湖泊 · Alpine Lake', { exact: true })).toHaveCount(0);
  await expect(remainingThemes.locator('.quick-input-list').getByText('替代主题', { exact: true })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.evaluate(() => globalThis.themeSelectionTask);
  // 历史包仍可查看，但不能将其已退休主题冒充当前可用主题。
  await page.evaluate(() => globalThis.workbench.commands.executeCommand('workbench.view.extensions'));
  await pluginsView.getByRole('combobox', { name: /插件管理范围|Plugin Management Scope/, exact: true }).selectOption({ label: '当前 Gateway' });
  await packageSection.locator('h3').getByRole('button').click();
  await page.getByRole('menuitem', { name: /已安装版本|Installed Versions/ }).click({ delay: 160 });
  const versionsPicker = page.locator('.quick-input-widget');
  await expect(versionsPicker).toBeVisible();
  await versionsPicker.locator('input').fill(input.initialVersion);
  await page.keyboard.press('Enter');
  const retiredDetails = page.locator('.service-plugin-editor[data-package-id="boxteam.alpine-lake"]');
  await expect(retiredDetails).toBeVisible();
  await expect(retiredDetails.locator('[data-plugin-runtime-value]')).toHaveText(/未选用主题|Theme Not Selected/);
  await expect(retiredDetails.getByRole('button', { name: /应用主题：|Apply Theme:|关闭插件主题|Disable Plugin Theme/ })).toHaveCount(0);
  assert.deepEqual(result.pageErrors, []);
  result.phase = 'complete';
} catch (error) {
  result.error = String(error.stack ?? error);
  if (page) {
    try { await page.screenshot({ path: path.join(input.artifacts, 'failure.png') }); }
    catch (diagnosticError) { result.screenshotError = String(diagnosticError); }
  }
  throw error;
} finally {
  try { await writeFile(path.join(input.artifacts, 'theme-result.json'), JSON.stringify(result, null, 2)); }
  finally { await browser.close(); }
}
