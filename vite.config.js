import { defineConfig, loadEnv } from 'vite';
import { createMpgApiPlugin } from './server/apiPlugin.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const [k, v] of Object.entries(env)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
  return {
    server: {
      port: Number(process.env.PORT) || 5173,
      host: process.env.HOST || '127.0.0.1',
    },
    preview: {
      port: Number(process.env.PORT) || 5173,
      host: process.env.HOST || '127.0.0.1',
    },
    plugins: [createMpgApiPlugin()],
  };
});
