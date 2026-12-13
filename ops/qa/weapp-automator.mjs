import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/client/package.json', import.meta.url));
const Connection = require('miniprogram-automator/out/Connection').default;
const MiniProgram = require('miniprogram-automator/out/MiniProgram').default;

// The official 0.12.1 SDK expects SDKVersion; current DevTools returns version.
// Keep this adaptation outside application code and still verify the connected tool.
export async function connect() {
  let connection;
  for (let attempt = 0; attempt < 16; attempt++) {
    try { connection = await Connection.create('ws://127.0.0.1:9420'); break; }
    catch (error) { if (attempt === 15) throw error; await new Promise(resolve => setTimeout(resolve, 500)); }
  }
  let timer;
  const info = await Promise.race([connection.send('Tool.getInfo'), new Promise((_, reject) => { timer = setTimeout(() => { connection.dispose(); reject(new Error('DevTools simulator is not ready')); }, 12000); })]).finally(() => clearTimeout(timer));
  const app = new MiniProgram(connection);
  if (info.SDKVersion) await app.checkVersion();
  else if (!/^2\.01\./.test(info.version || '')) { connection.dispose(); throw new Error('Unreviewed DevTools automation version'); }
  return app;
}
