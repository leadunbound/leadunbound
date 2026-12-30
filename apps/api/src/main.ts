import { createApp } from './app.js';
import { loadConfig } from './config.js';

const app = await createApp(loadConfig());
console.log(`API listening on ${app.url}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
