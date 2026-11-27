import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';

const input = JSON.parse(process.env.BOXTEAM_THEME_UI_FIXTURE);
const result = { phase: 'initialization', pageErrors: [], samples: [], responses: [], settingsEdits: [] };
const inventoryReads = [], observations = [];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, headless: true });
let page, root;
const choose = async enabled => {
  await page.waitForFunction(() => !!globalThis.workbench?.commands);
  await expect(page.locator(`button[data-session-id="${result.sessionId}"]`)).toBeVisible();
  await page.evaluate(() => { globalThis.themeSelectionTask = globalThis.workbench.commands.executeCommand('boxteam.appearance.selectPluginTheme'); });
  const picker = page.locator('.quick-input-widget');
  await expect(picker).toBeVisible();
  await picker.locator('.quick-input-list .monaco-list-row').filter({ hasText: enabled ? '雪山湖泊 · Alpine Lake' : /关闭插件主题|Disable Plugin Theme/ }).click();
  await expect(picker).toBeHidden();
  await page.evaluate(async () => { await globalThis.themeSelectionTask; });
};
const state = () => root.evaluate(node => ({ background: getComputedStyle(node).backgroundImage,
  sidebar: getComputedStyle(node).getPropertyValue('--vscode-sideBar-background'),
  chat: getComputedStyle(node).getPropertyValue('--vscode-boxteam-chat-requestForeground') }));
try {
  page = await browser.newPage({ viewport: { width: 1585, height: 992 } });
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
  await expect(root).toBeVisible();
  await page.waitForFunction(() => performance.getEntriesByName('code/didRestoreEditors', 'mark').length > 0);
  await page.waitForFunction(() => !!globalThis.workbench?.commands);
  const created = await page.evaluate(async () => {
    const credential = await (await fetch('/api/gateway/auth/local-credential')).json();
    const auth = { 'X-Local-Token': credential.data.token, 'Content-Type': 'application/json' };
    const workspaces = await (await fetch('/api/gateway/workspaces', { headers: auth })).json();
    const owner = workspaces.data.active_workspace;
    const response = await fetch('/api/v1/sessions', { method: 'POST', headers: { ...auth,
      'X-BoxTeam-Target-Gateway-Id': owner.gateway_id, 'X-BoxTeam-Workspace-Id': owner.workspace_id },
      body: JSON.stringify({ title: '雪山湖泊主题预览', agent_id: 'default' }) });
    return { status: response.status, body: await response.json(), requestId: response.headers.get('X-Request-ID') };
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.equal(created.body.request_id, created.requestId);
  result.sessionId = created.body.data.session_id;
  await page.evaluate(() => globalThis.workbench.commands.executeCommand('boxteam.sessions.refresh'));
  await page.locator(`button[data-session-id="${created.body.data.session_id}"]`).dblclick();
  await expect(page.locator('.new-chat-input-area')).toBeVisible();
  // 完整页面初始化完成后取得原配色，避免将启动占位色当作恢复基准。
  const initial = result.initial = await state();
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
  assert.notEqual(active.sidebar, initial.sidebar);
  assert(active.chat.includes('102a39') || active.chat.includes('16, 42, 57'));
  await expect(root.locator(':scope > .monaco-grid-view')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: path.join(input.artifacts, 'alpine-lake-workbench.png') });
  result.phase = 'user-overrides';
  await saveAppearance(current => ({ ...current, overrides: { colors: { 'sideBar.background': '#003344e0' },
    surfaces: { composer: { radius: 4 } } } }));
  await expect.poll(() => root.evaluate(node => getComputedStyle(node).getPropertyValue('--boxteam-theme-composer-radius'))).toBe('4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('border-radius', '4px');
  await expect(page.locator('.new-chat-input-area')).toHaveCSS('backdrop-filter', 'blur(12px)');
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
