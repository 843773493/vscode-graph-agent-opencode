#!/usr/bin/env node

import { main } from "../src/cli.mjs";

// Windows 桌面入口只等待本次启动结果，之后 Launcher 独立监督 Gateway。
function replyToDesktop(result) {
  if (!process.connected) return;
  process.send(result, () => { if (process.connected) process.disconnect(); });
}

try {
  await main(process.argv.slice(2), { onReady: process.connected ? url => replyToDesktop({ url }) : undefined });
} catch (error) {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  replyToDesktop({ error: detail });
  process.stderr.write(`boxteam: ${detail}\n`);
  process.exitCode = 1;
}
