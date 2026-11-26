import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PluginChannelError } from "@boxteam/plugin-sdk/channels";
import Ajv2020 from "ajv/dist/2020.js";

import { ChannelProviderOwner } from "../../../../resources/plugins/gateway-channels/src/accounts.mjs";
import { RegistrationFlows } from "../../../../resources/plugins/gateway-channels/src/flows.mjs";
import { providerError, qrCodeData, sdkLogger } from "../../../../resources/plugins/gateway-channels/src/shared.mjs";
import {
  FeishuAccountConnection,
  createFeishuHttp,
  parseTextMessage,
} from "../../../../resources/plugins/gateway-channels/src/platforms/feishu.mjs";
import {
  QqAccountConnection,
  createQqQr,
  verifyQqCredentials,
} from "../../../../resources/plugins/gateway-channels/src/platforms/qq.mjs";

function runtimeLogger(records = []) {
  const logger = {
    debug: (...values) => records.push(["debug", ...values]),
    info: (...values) => records.push(["info", ...values]),
    warning: (...values) => records.push(["warning", ...values]),
    error: (...values) => records.push(["error", ...values]),
    critical: (...values) => records.push(["critical", ...values]),
    withContext: () => logger,
  };
  return logger;
}

function account(accountId, providerId = "channels.qq") {
  return {
    account_id: accountId,
    provider_id: providerId,
    platform_identity: `bot-${accountId}`,
    display_name: accountId,
    registration_method: "credentials",
    connect_enabled: true,
    parameters: {},
    credentials: { app_id: `app-${accountId}`, app_secret: `secret-${accountId}` },
  };
}

function sendRequest(accountId, conversationKind = "direct") {
  return {
    account_id: accountId,
    conversation: {
      conversation_kind: conversationKind,
      conversation_id: `chat-${accountId}`,
      ...(conversationKind === "group" ? { topic_id: `topic-${accountId}` } : {}),
      display_name: `chat-${accountId}`,
    },
    source_message_id: `source-${accountId}`,
    segment: { delivery_id: `delivery-${accountId}`, segment_index: 0, text: "回复正文" },
    reply_deadline_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

function registrationRequest(flowId, registrationMethod = "qr") {
  return {
    action: "begin",
    flow_id: flowId,
    registration_method: registrationMethod,
    ...(registrationMethod === "credentials"
      ? { credentials: { app_id: "app", app_secret: "secret" } }
      : {}),
  };
}

const registrationContext = {
  signal: new AbortController().signal,
  providerIdentity: {
    package_id: "test.channels",
    package_version: "1.0.0",
    plugin_id: "channels",
    provider_id: "channels.test",
  },
};

test("未配置账号容器即可首次启用，账号条目仍按完整结构校验", () => {
  const manifest = JSON.parse(readFileSync(new URL(
    "../../../../resources/plugins/gateway-channels/plugin.jsonc", import.meta.url,
  ), "utf8"));
  const schema = manifest.plugins[0].contributes.configuration;
  const validate = new Ajv2020({ strict: false }).compile(schema);

  for (const parameters of [{}, { channels: {} }, { channels: { accounts: {} } }]) {
    assert.equal(validate(parameters), true, JSON.stringify(validate.errors));
  }
  assert.equal(validate({
    channels: { accounts: { entries: { incomplete: { provider_id: "channels.qq" } } } },
  }), false);
  assert.ok(validate.errors.some(error => error.keyword === "required"));
});

test("QQ 只接收私聊与官方群 @ 事件，并使用原消息身份被动回复", async () => {
  const events = [];
  const connection = new QqAccountConnection({
    account: account("qq"), runtimeLogger: runtimeLogger(), emit: event => events.push(event),
  });
  connection.identity = { platform_identity: "bot-qq" };
  const base = {
    author: { id: "user-1", name: "用户" },
    content: "问题",
    timestamp: new Date().toISOString(),
    messageId: "qq-message-1",
  };
  await connection.receive({ ...base, rawEventType: "GROUP_MESSAGE_CREATE", kind: "group", groupOpenid: "group-1" });
  await connection.receive({ ...base, rawEventType: "GROUP_AT_MESSAGE_CREATE", kind: "group",
    groupOpenid: "group-1", author: { id: "bot-qq", isBot: true } });
  assert.equal(events.length, 0);

  await connection.receive({ ...base, rawEventType: "C2C_MESSAGE_CREATE", kind: "c2c" });
  assert.equal(events.length, 1);
  assert.equal(events[0].event_id, "qq-message-1");
  assert.equal(events[0].message.trigger_kind, "direct_text");
  assert.equal(events[0].message.reply_budget, 4);

  let sent;
  connection.bot = {
    connectionState: "connected",
    async sendText(target, text) { sent = { target, text }; return { id: "qq-receipt" }; },
  };
  assert.equal(await connection.send(sendRequest("qq")), "qq-receipt");
  assert.deepEqual(sent, {
    target: { scope: "c2c", targetId: "chat-qq", msgId: "source-qq" },
    text: "回复正文",
  });

  connection.bot.sendText = async () => { throw Object.assign(new Error("拒绝"), { httpStatus: 403 }); };
  await assert.rejects(connection.send(sendRequest("qq")), error => error.deliveryOutcome === "failed");
  connection.bot.sendText = async () => { throw new Error("连接中断"); };
  await assert.rejects(connection.send(sendRequest("qq")), error => error.deliveryOutcome === "unknown");
});

test("QQ 显式代理在导入或构造 SDK 前拒绝", async () => {
  let constructed = 0;
  const sdk = { QQBot: class { constructor() { constructed += 1; } } };
  const options = {
    credentials: { appId: "app", appSecret: "secret" },
    proxyUrl: "http://127.0.0.1:7890",
    signal: new AbortController().signal,
    runtimeLogger: runtimeLogger(),
    sdk,
  };
  await assert.rejects(verifyQqCredentials(options), error => error.code === "proxy_not_supported");
  await assert.rejects(createQqQr({ flow: {}, ...options }), error => error.code === "proxy_not_supported");
  assert.equal(constructed, 0);
});

test("QQ 在启动扫码 SDK 或等待连接前响应已经发生的取消", async () => {
  const cancelled = new Error("QQ 测试取消");
  const controller = new AbortController();
  controller.abort(cancelled);
  let starts = 0;
  await assert.rejects(createQqQr({
    flow: {},
    signal: controller.signal,
    runtimeLogger: runtimeLogger(),
    sdk: { startQrConnect() { starts += 1; } },
  }), error => error === cancelled);
  assert.equal(starts, 0);

  const connection = new QqAccountConnection({
    account: account("qq"), runtimeLogger: runtimeLogger(), emit: async () => {},
  });
  connection.bot = Object.assign(new EventEmitter(), { connectionState: "connecting" });
  setImmediate(() => connection.bot?.emit("ready"));
  await assert.rejects(connection.waitForConnected(controller.signal), error => error === cancelled);
});

test("飞书群聊只接受结构化 @，回复复用原消息且区分 4xx 与 5xx", async () => {
  const packet = {
    header: { event_id: "feishu-event", tenant_key: "tenant" },
    event: {
      sender: { sender_type: "user", sender_id: { open_id: "sender" }, sender_name: "用户" },
      message: {
        message_type: "text",
        chat_type: "group",
        message_id: "feishu-message",
        chat_id: "feishu-chat",
        create_time: String(Date.now()),
        content: JSON.stringify({ text: "@机器人 问题" }),
        mentions: [],
      },
    },
  };
  assert.equal(parseTextMessage(packet, "bot-open-id"), null);
  packet.event.message.mentions = [{ id: { open_id: "bot-open-id" } }];
  const parsed = parseTextMessage(packet, "bot-open-id");
  assert.equal(parsed.eventId, "feishu-event");
  assert.equal(parsed.mentioned, true);

  let reply;
  const connection = new FeishuAccountConnection({
    account: account("feishu", "channels.feishu"), runtimeLogger: runtimeLogger(), emit: async () => {},
  });
  connection.ws = { getConnectionStatus: () => ({ state: "connected" }) };
  connection.client = { im: { v1: { message: { reply: async value => {
    reply = value;
    return { code: 0, data: { message_id: "feishu-receipt" } };
  } } } } };
  const firstRequest = sendRequest("feishu", "group");
  firstRequest.segment.delivery_id = `delivery_${"a".repeat(48)}`;
  assert.equal(await connection.send(firstRequest), "feishu-receipt");
  assert.deepEqual(reply.path, { message_id: "source-feishu" });
  assert.equal(reply.data.reply_in_thread, true);
  assert.match(reply.data.uuid, /^[0-9a-f]{32}$/);
  const firstUuid = reply.data.uuid;
  assert.equal(await connection.send(firstRequest), "feishu-receipt");
  assert.equal(reply.data.uuid, firstUuid);
  const implicitFirstSegment = { ...firstRequest.segment };
  delete implicitFirstSegment.segment_index;
  assert.equal(await connection.send({
    ...firstRequest,
    segment: implicitFirstSegment,
  }), "feishu-receipt");
  assert.equal(reply.data.uuid, firstUuid);
  assert.equal(await connection.send({
    ...firstRequest,
    segment: { ...firstRequest.segment, segment_index: 1 },
  }), "feishu-receipt");
  assert.notEqual(reply.data.uuid, firstUuid);

  connection.client.im.v1.message.reply = async () => {
    throw Object.assign(new Error("Request failed with status code 400"), {
      response: {
        status: 400,
        data: {
          code: 99992402,
          msg: "field validation failed",
          error: { arbitrary_body: "不得进入公开错误" },
        },
      },
    });
  };
  await assert.rejects(connection.send(sendRequest("feishu")), error =>
    error.deliveryOutcome === "failed"
      && error.code === "feishu_rejected"
      && error.message.includes("code=99992402")
      && error.message.includes("message=field validation failed")
      && !error.message.includes("arbitrary_body"));
  connection.client.im.v1.message.reply = async () => {
    throw Object.assign(new Error("服务异常"), { response: { status: 500 } });
  };
  await assert.rejects(connection.send(sendRequest("feishu")), error => error.deliveryOutcome === "unknown");
});

test("飞书显式代理同时注入 HTTP 与 WebSocket", async () => {
  const proxyUrl = "http://127.0.0.1:7890";
  const prepared = createFeishuHttp({ proxyUrl });
  assert.strictEqual(prepared.http.defaults.httpAgent, prepared.agent);
  assert.strictEqual(prepared.http.defaults.httpsAgent, prepared.agent);

  let clientOptions;
  let wsOptions;
  class Client {
    constructor(options) {
      clientOptions = options;
      this.im = { v1: { message: { reply: async () => ({ code: 0, data: { message_id: "id" } }) } } };
    }
    async request() {
      return { code: 0, bot: { open_id: "bot-feishu", app_name: "飞书机器人" } };
    }
  }
  class EventDispatcher {
    register() { return this; }
  }
  class WSClient {
    constructor(options) { wsOptions = options; this.options = options; }
    async start() { this.options.onReady(); }
    getConnectionStatus() { return { state: "connected" }; }
    close() {}
  }
  const sdk = {
    Client, EventDispatcher, WSClient,
    Domain: { Feishu: "https://open.feishu.cn", Lark: "https://open.larksuite.com" },
    LoggerLevel: { info: "info" },
  };
  const connection = new FeishuAccountConnection({
    account: account("feishu", "channels.feishu"),
    proxyUrl,
    runtimeLogger: runtimeLogger(),
    emit: async () => {},
    sdk,
  });
  await connection.start(new AbortController().signal);
  assert.strictEqual(clientOptions.httpInstance, wsOptions.httpInstance);
  assert.strictEqual(wsOptions.agent, wsOptions.httpInstance.defaults.httpAgent);
  await connection.close();
});

test("飞书在 WebSocket 启动期间发生取消时立即终止 ready 等待", async () => {
  const cancelled = new Error("飞书测试取消");
  const controller = new AbortController();
  class Client {
    constructor() {
      this.im = { v1: { message: { reply: async () => ({ code: 0, data: { message_id: "id" } }) } } };
    }
    async request() {
      return { code: 0, bot: { open_id: "bot-feishu", app_name: "飞书机器人" } };
    }
  }
  class EventDispatcher {
    register() { return this; }
  }
  class WSClient {
    constructor(options) { this.options = options; }
    async start() {
      controller.abort(cancelled);
      setImmediate(() => this.options.onReady());
    }
    getConnectionStatus() { return { state: "connected" }; }
    close() {}
  }
  const connection = new FeishuAccountConnection({
    account: account("feishu", "channels.feishu"),
    runtimeLogger: runtimeLogger(),
    emit: async () => {},
    sdk: {
      Client, EventDispatcher, WSClient,
      Domain: { Feishu: "https://open.feishu.cn", Lark: "https://open.larksuite.com" },
      LoggerLevel: { info: "info" },
    },
  });
  await assert.rejects(connection.start(controller.signal), error => error.message === cancelled.message);
});

test("多账号 reconcile 停用一个账号不会重启或停止另一个账号", async () => {
  const instances = new Map();
  class Connection {
    constructor({ account: value }) {
      this.account = value;
      this.starts = 0;
      this.stops = 0;
      instances.set(value.account_id, this);
    }
    async start() { this.starts += 1; }
    async send() { return `receipt-${this.account.account_id}`; }
    async close() { this.stops += 1; }
  }
  const owner = new ChannelProviderOwner({
    providerId: "channels.qq",
    textLimits: { max_segment_characters: 5000, max_reply_segments: 5, reply_window_seconds: 3600 },
    runtimeLogger: runtimeLogger(),
    verifyCredentials: async () => {},
    createQr: async () => {},
    Connection,
  });
  const events = [];
  const context = {
    signal: new AbortController().signal,
    providerIdentity: { package_id: "test", package_version: "1", plugin_id: "channels", provider_id: "channels.qq" },
    emit: async event => { events.push(event); },
  };
  const first = {
    configuration_revision: "revision-1",
    accounts: [account("a"), account("b")],
  };
  assert.deepEqual((await owner.reconcileAccounts(first, context)).map(value => value.connection_state),
    ["connected", "connected"]);
  const b = instances.get("b");
  const second = {
    configuration_revision: "revision-2",
    accounts: [{ ...first.accounts[0], connect_enabled: false }, first.accounts[1]],
  };
  const statuses = await owner.reconcileAccounts(second, context);
  assert.deepEqual(statuses.map(value => value.connection_state), ["stopped", "connected"]);
  assert.equal(instances.get("a").stops, 1);
  assert.strictEqual(instances.get("b"), b);
  assert.equal(b.starts, 1);
  assert.equal(b.stops, 0);
  assert.equal(await owner.send(sendRequest("b"), context), "receipt-b");
  await assert.rejects(owner.send(sendRequest("a"), context),
    error => error.deliveryOutcome === "failed" && error.code === "account_not_connected");
  await owner.close();
});

test("启动失败的连接必须成功关闭后才能重试", async () => {
  const instances = [];
  class Connection {
    constructor() {
      const previous = instances.at(-1);
      if (previous) assert.equal(previous.closed, true, "原连接未关闭前不得创建第二个连接");
      this.generation = instances.length + 1;
      this.closes = 0;
      this.closed = false;
      instances.push(this);
    }
    async start() {
      if (this.generation === 1) throw new Error("首次连接失败");
    }
    async close() {
      this.closes += 1;
      if (this.generation === 1 && this.closes === 1) throw new Error("首次关闭失败");
      this.closed = true;
    }
  }
  const owner = new ChannelProviderOwner({
    providerId: "channels.qq",
    textLimits: { max_segment_characters: 5000, max_reply_segments: 5, reply_window_seconds: 3600 },
    runtimeLogger: runtimeLogger(),
    verifyCredentials: async () => {},
    createQr: async () => {},
    Connection,
  });
  const context = {
    signal: new AbortController().signal,
    providerIdentity: { package_id: "test", package_version: "1", plugin_id: "channels", provider_id: "channels.qq" },
    emit: async () => {},
  };
  const configured = account("retry");

  const failed = await owner.reconcileAccounts({
    configuration_revision: "revision-1", accounts: [configured],
  }, context);
  assert.equal(failed[0].connection_state, "failed");
  assert.equal(failed[0].failure.code, "account_stop_failed");
  assert.equal(owner.records.get("retry").connection, instances[0]);
  assert.equal(instances.length, 1);

  const retried = await owner.reconcileAccounts({
    configuration_revision: "revision-2", accounts: [configured],
  }, context);
  assert.equal(retried[0].connection_state, "connected");
  assert.equal(instances[0].closes, 2);
  assert.equal(instances[0].closed, true);
  assert.equal(instances.length, 2);
  await owner.close();
});

test("第三方异常与 SDK 日志在进入 owner 前移除凭据", () => {
  const secret = "credential-secret-value";
  const error = providerError(new Error(`请求失败 ${secret}`), { secrets: [secret] });
  assert.equal(error.message.includes(secret), false);
  const records = [];
  sdkLogger(runtimeLogger(records), [secret]).error("SDK", new Error(`泄露 ${secret}`));
  assert.equal(JSON.stringify(records).includes(secret), false);
  assert.ok(error instanceof PluginChannelError);
});

test("扫码展示使用 PNG data URL 且保留原授权链接内容", async () => {
  const authorizationUri = "https://example.com/authorize?device_code=short-lived";
  const image = await qrCodeData(authorizationUri);
  assert.match(image, /^data:image\/png;base64,/);
  assert.equal(image.includes(authorizationUri), false);
});

test("注册 flow 到期释放候选秘密，终态不留在运行 Map", async () => {
  let candidateFlow;
  let cancellations = 0;
  const flows = new RegistrationFlows({
    providerId: "channels.test",
    verifyCredentials: async () => { throw new Error("凭据拒绝"); },
    createQr: async ({ flow }) => {
      candidateFlow = flow;
      flow.status = "save_ready";
      flow.nextAction = "confirm";
      flow.expiresAt = Date.now() + 20;
      flow.material = {
        account: { platform_identity: "bot", display_name: "Bot" },
        parameters: {},
        credentials: { app_id: "app", app_secret: "secret" },
      };
      flow.poll = async () => {};
      flow.cancel = () => { cancellations += 1; };
    },
  });

  const failed = await flows.call(
    registrationRequest("failed", "credentials"), registrationContext,
  );
  assert.equal(failed.flow.status, "failed");
  assert.equal(flows.flows.size, 0);

  const ready = await flows.call(registrationRequest("candidate"), registrationContext);
  assert.equal(ready.flow.status, "save_ready");
  assert.equal(flows.flows.size, 1);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(flows.flows.size, 0);
  assert.equal(candidateFlow.material, undefined);
  assert.equal(cancellations, 1);
});
