import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { TestRunContext } from '../../../harness/js/run-context.mjs';
import { planChatCalls, testControl } from '../../../support/e2e_control/browser_client.mjs';

const required = name => { if (!process.env[name]) throw new Error(`缺少 ${name}`); return process.env[name]; };
const run = TestRunContext.fromTestFile('tests/integration/clients/web/test_execution_steering.py');
const result = { phase: 'initialize', pageErrors: [], receipts: [], handoffs: [],
  boundary: '正式Workbench、真实Gateway和工作区；仅模型HTTP transport使用仓库精确回放，不拦截业务响应' };
let failure, page;
try {
  const browser = await chromium.launch({ executablePath: required('PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  run.addCleanup('steer-browser', () => browser.close());
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const pages = await Promise.all(contexts.map(context => context.newPage()));
  page = pages[0];
  for (const target of pages) {
    target.on('pageerror', error => result.pageErrors.push(String(error)));
    await target.goto(required('BOXTEAM_BROWSER_BASE_URL'), { waitUntil: 'domcontentloaded' });
    await expect(target.locator('.native-session-navigation')).toBeVisible({ timeout: 30_000 });
  }
  const api = async (path, body) => {
    const started = performance.now();
    const response = await page.evaluate(async ({ path, body, owner }) => {
      const token = (await (await fetch('/api/gateway/auth/local-credential')).json()).data.token;
      const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Local-Token': token,
          ...(owner ? { 'X-BoxTeam-Target-Gateway-Id': owner.gateway_id, 'X-BoxTeam-Workspace-Id': owner.workspace_id } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const raw = await response.text(), envelope = JSON.parse(raw), requestId = response.headers.get('X-Request-ID');
      if (!response.ok || envelope.code !== 0 || !requestId || requestId !== envelope.request_id)
        throw new Error(JSON.stringify({ path, status: response.status, envelope, requestId }));
      return { data: envelope.data, receipt: { path, requestId, status: response.status,
        bytes: new TextEncoder().encode(raw).byteLength } };
    }, { path, body, owner: result.owner });
    result.receipts.push({ ...response.receipt, elapsedMs: performance.now() - started });
    return response.data;
  };
  await api('/api/gateway/health');
  result.owner = (await api('/api/gateway/workspaces')).active_workspace;
  await api('/api/v1/workspace');
  const session = await api('/api/v1/sessions', { title: '双端补充原执行' });
  const thread = session.thread_id;
  const uri = `boxteam://${result.owner.gateway_id}/workspace/${result.owner.workspace_id}/resources/session/${session.session_id}/threads/${thread}`;
  for (const target of pages) {
    await target.evaluate(uri => globalThis.workbench.commands.executeCommand('_workbench.open', uri), uri);
  }
  const section = target => target.locator(`section.boxteam-thread[data-session-id="${session.session_id}"][data-thread-id="${thread}"]`);
  const composer = target => section(target).locator('[data-testid="composer-input"]');
  for (const target of pages) await expect(composer(target)).toBeEnabled({ timeout: 30_000 });
  await composer(pages[1]).fill('观察端独立草稿');
  const finalText = '第一补充完成\n' + Array.from({ length: 80 }, (_, index) => `阅读锚点 ${index}\n\n`).join('');
  const calls = await planChatCalls(session.session_id, thread,
    [{ label: 'old-first', text: '旧响应尚未结束' }, { label: 'new-first', text: finalText },
      { label: 'old-offline', text: '第二次旧响应' }, { label: 'new-offline', text: '离线补充完成' }],
    'big-pickle', required('BOXTEAM_STEER_MODEL_ENDPOINT') + '/chat/completions');
  for (const operation_id of [calls[0], calls[2]]) {
    await testControl({ action: 'arm', operation_id, phase: 'model.response_frame/1' });
    run.addCleanup(`release-${operation_id}`, () => testControl({ action: 'release', operation_id, phase: 'model.response_frame/1' }));
  }
  const submitSupplement = async text => {
    await composer(page).fill(text);
    await section(page).locator('[data-testid="composer-send"]').click({ button: 'right' });
    const action = page.getByRole('menuitem', { name: '补充当前执行', exact: true });
    await expect(action).toBeEnabled({ timeout: 15_000 });
    const accepted = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/steer'));
    const started = performance.now();
    await action.click();
    const response = await accepted;
    expect(response.status()).toBe(200);
    const envelope = await response.json();
    expect(response.headers()['x-request-id']).toBe(envelope.request_id);
    result.receipts.push({ path: new URL(response.url()).pathname, requestId: envelope.request_id,
      status: response.status(), data: envelope.data });
    await expect(composer(page)).toHaveValue('');
    return started;
  };
  result.phase = 'live-handoff';
  await composer(page).fill('原始请求一');
  await section(page).locator('[data-testid="composer-send"]').click();
  await testControl({ action: 'acknowledged', operation_id: calls[0], phase: 'model.response_frame/1' });
  const firstStarted = await submitSupplement('第一条补充输入');
  for (const target of pages) {
    await expect(section(target).locator('.chat-user-bubble').filter({ hasText: '第一条补充输入' })).toBeVisible({ timeout: 30_000 });
    await expect(section(target)).toContainText('第一补充完成', { timeout: 30_000 });
  }
  result.handoffs.push({ scenario: 'live', elapsedMs: performance.now() - firstStarted });
  await expect(composer(pages[1])).toHaveValue('观察端独立草稿');
  const scroller = section(pages[1]).locator('[data-virtuoso-scroller]');
  await scroller.hover();
  await pages[1].mouse.wheel(0, -10000);
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeLessThan(5);
  result.phase = 'offline-handoff';
  await composer(page).fill('原始请求二');
  await section(page).locator('[data-testid="composer-send"]').click();
  await testControl({ action: 'acknowledged', operation_id: calls[2], phase: 'model.response_frame/1' });
  await expect(section(pages[1]).getByRole('button', { name: '暂停推进', exact: true })).toBeVisible({ timeout: 20_000 });
  await contexts[1].setOffline(true);
  const offlineStarted = await submitSupplement('离线期间迅速应用的输入');
  await expect(section(page)).toContainText('离线补充完成', { timeout: 30_000 });
  await contexts[1].setOffline(false);
  await expect(section(pages[1]).getByRole('button', { name: '暂停推进', exact: true })).toBeHidden({ timeout: 30_000 });
  await expect(composer(pages[1])).toHaveValue('观察端独立草稿');
  expect(await scroller.evaluate(element => element.scrollTop)).toBeLessThan(5);
  // 回看窗口不物化页外正文；先核阅读位置，再由用户入口跳回最新检查新输入。
  await section(pages[1]).getByRole('button', { name: '跳到最新消息', exact: true }).click();
  await expect(section(pages[1]).locator('.chat-user-bubble').filter({ hasText: '离线期间迅速应用的输入' }))
    .toBeVisible({ timeout: 30_000 });
  result.handoffs.push({ scenario: 'offline-reconnect', elapsedMs: performance.now() - offlineStarted });
  await contexts[0].close();
  page = pages[1];
  await pages[1].reload({ waitUntil: 'domcontentloaded' });
  await expect(composer(pages[1])).toHaveValue('观察端独立草稿', { timeout: 30_000 });
  const latest = section(pages[1]).getByRole('button', { name: '跳到最新消息', exact: true });
  if (await latest.isVisible()) await latest.click();
  await expect(section(pages[1])).toContainText('离线期间迅速应用的输入', { timeout: 30_000 });
  result.phase = 'warm-receipts';
  const accepted = result.receipts.findLast(item => item.data?.operation_id);
  const samples = [];
  for (let index = 0; index < 20; index++) {
    const receipt = await api(`${accepted.path}/${accepted.data.operation_id}`);
    expect(receipt.operation_id).toBe(accepted.data.operation_id);
    expect(receipt.status).toBe('applied');
    samples.push(result.receipts.at(-1));
  }
  const times = samples.map(item => item.elapsedMs).sort((a, b) => a - b);
  result.warmReceipts = { samples, p50: times[9], p95: times[18], max: times[19] };
  expect(Math.max(...samples.map(item => item.bytes))).toBeLessThanOrEqual(512 * 1024);
  expect(result.warmReceipts.p95).toBeLessThanOrEqual(500);
  expect(result.warmReceipts.max).toBeLessThanOrEqual(1500);
  result.phase = 'complete';
} catch (error) {
  failure = error;
  result.error = String(error);
  if (page && !page.isClosed()) await page.screenshot({ path: required('BOXTEAM_BROWSER_SCREENSHOT_PATH'), fullPage: true }).catch(error => { result.screenshotError = String(error); });
} finally {
  try { await run.close(); } catch (error) { failure = failure ? new AggregateError([failure, error]) : error; }
  await writeFile(required('BOXTEAM_BROWSER_RESULT_PATH'), JSON.stringify(result, null, 2));
}
if (failure) throw failure;
