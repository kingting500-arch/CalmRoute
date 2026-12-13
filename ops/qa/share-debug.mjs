import { connect } from './weapp-automator.mjs';
import { tree } from './weapp-tree.mjs';
const app = await connect();
const timer = setTimeout(() => { app.disconnect(); process.exit(1); }, 35000);
app.on('exception', value => console.log('exception', JSON.stringify(value)));
app.on('console', value => console.log('console', JSON.stringify(value).slice(0, 1200)));
try {
  await app.evaluate(() => { const previous = console.error; console.error = (...args) => previous(...args.map(arg => arg?.stack || arg?.message || arg)); });
  const context = await (await fetch('http://127.0.0.1:3339/qa/context')).json();
  const shared = await (await fetch(`http://127.0.0.1:3339/api/share/${context.shareToken}`)).json();
  await app.mockWxMethod('request', { statusCode: 200, data: shared });
  await app.reLaunch(`/pages/trip/detail/index?token=${context.shareToken}`);
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setTimeout(resolve, 3500));
    console.log(JSON.stringify(await tree(app)));
  }
} finally { clearTimeout(timer); await app.restoreWxMethod('request'); app.disconnect(); }
