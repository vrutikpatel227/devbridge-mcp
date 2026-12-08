import { DevBridgeServer } from './index.js';

async function main() {
  const server = new DevBridgeServer();
  const info = await server.start();
  console.log(`\n[DevBridge Server] Listening on http://${info.host}:${info.port}`);
  console.log(`[DevBridge Server] Agent WebSocket: ${info.wsUrl}\n`);

  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('DevBridge Server fatal error:', err);
  process.exit(1);
});
