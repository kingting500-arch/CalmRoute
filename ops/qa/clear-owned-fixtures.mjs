import { connect } from './weapp-automator.mjs';
const app = await connect();
try {
  for (const method of ['request', 'login', 'setStorageSync', 'removeStorageSync', 'getStorageSync']) await app.restoreWxMethod(method);
  console.log(await app.evaluate(() => {
    if (wx.getStorageSync('token') !== 'qa-fixture-not-a-real-token') return { removed: false, reason: 'no owned QA login' };
    const owner = wx.getStorageSync('userId');
    const keys = wx.getStorageInfoSync().keys.filter(key => key.startsWith(`cache:travel:${owner}:`));
    for (const key of [...keys, 'token', 'userId', 'nickname', 'avatarUrl']) wx.removeStorageSync(key);
    return { removed: true, scope: 'synthetic QA login and its own cache only' };
  }));
} finally { app.disconnect(); }
