// Synthetic, explicitly labelled design fixtures; not evidence of provider facts.
import { connect } from './weapp-automator.mjs';
import { tree, waitFor } from './weapp-tree.mjs';
import { resolve } from 'node:path';
const app = await connect();
const timer = setTimeout(() => { app.disconnect(); process.exit(1); }, 90000);
const get = async path => (await fetch(`http://127.0.0.1:3339${path}`)).json();
const output = resolve('docs/design/qa/v2');
const snap = async name => { await new Promise(r => setTimeout(r, 1800)); await app.screenshot({ path: resolve(output, name) }); };
try {
  const context = await get('/qa/context');
  const home = await get('/api/planning/home');
  const envelope = await get(`/api/trips/${context.tripId}`);
  const shared = await get(`/api/share/${context.shareToken}`);
  const trip = envelope.trip;
  const specifications = [
    ['西湖慢走', 'ATTRACTION', '10:00', '11:30', '留 90 分钟，累了就坐一会儿'],
    ['湖边午餐', 'DINING', '12:00', '13:00', '餐厅待选，先留足吃饭时间'],
    ['回住处休息', 'FREE_TIME', '13:30', '15:00', '午后留白，不赶景点'],
    ['河坊街闲逛', 'ATTRACTION', '16:00', '17:30', '走走停停，傍晚再出门'],
  ];
  const nodes = specifications.map(([title,type,start,end,notes], index) => ({ ...trip.nodes[index], title, type, startTime:`2026-09-26T${start}:00+08:00`, endTime:`2026-09-26T${end}:00+08:00`, location:'', latitude:null, longitude:null, notes, metadata:{} }));
  const second = { ...nodes[2], id: 'visual-second-day', startTime:'2026-09-27T10:00:00+08:00', endTime:'2026-09-27T11:00:00+08:00' };
  Object.assign(trip, { title:'杭州，慢慢过两天', startDate:'2026-09-26', endDate:'2026-09-27', nodes:[...nodes,second] });
  home.trips = [{...home.trips[0], title:trip.title, startDate:trip.startDate, endDate:trip.endDate}];
  home.sessions = home.sessions.slice(0,1).map(s => ({...s, profile:{...s.profile,destination:'苏州'}, draft:s.draft ? {...s.draft,title:'苏州两日',destination:'苏州'}:null}));
  Object.assign(shared.trip, { title:trip.title,startDate:trip.startDate,endDate:trip.endDate,nodes:trip.nodes.map(n=>({...n,notes:''})) });
  const fixtures = { '/auth/wx-login':{token:'qa-fixture-not-a-real-token',user:{id:context.userId,nickname:'旅行者',avatarUrl:''}}, '/planning/home':home, [`/trips/${trip.id}`]:envelope, [`/trips/${trip.id}/insights`]:await get(`/api/trips/${trip.id}/insights`), [`/share/${context.shareToken}`]:shared };
  await app.mockWxMethod('login', {code:'qa-fixture-code'});
  await app.mockWxMethod('getStorageSync', function(key, owner) { return key === 'userId' ? owner : key === 'token' ? 'qa-fixture-not-a-real-token' : ''; }, context.userId);
  await app.mockWxMethod('setStorageSync', function() {});
  await app.mockWxMethod('removeStorageSync', function() {});
  await app.mockWxMethod('request', function(options,replies) { const path=options.url.split('/api')[1];return {statusCode:replies[path]?200:404,data:replies[path]||{message:'visual fixture'}}; }, fixtures);
  await app.reLaunch(`/pages/trip/detail/index?id=${trip.id}`); await waitFor(app,{className:'travel-stop'});
  await app.reLaunch('/pages/index/index'); await waitFor(app,{className:'home-v2__trip'}); await snap('home-reference-state.png');
  await app.reLaunch(`/pages/trip/detail/index?id=${trip.id}`); await waitFor(app,{className:'travel-stop'}); await snap('trip-reference-state.png');
  await app.reLaunch(`/pages/share/view/index?token=${context.shareToken}`); await waitFor(app,{className:'share-v2__owner'}); await snap('share-reference-state.png');
  console.log(JSON.stringify({state:'synthetic approved-reference content; not live factual itinerary',viewport:await app.systemInfo(),page:(await tree(app)).route}));
} finally {
  clearTimeout(timer);
  for(const name of ['request','login','getStorageSync','setStorageSync','removeStorageSync']) await app.restoreWxMethod(name).catch(()=>undefined);
  app.disconnect();
}
