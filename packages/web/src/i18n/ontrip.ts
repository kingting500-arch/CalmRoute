import type { SupportedLocale } from '@huaixu/shared';
import { locales } from './locale';

const messages = {
  today: ['今天', '今天', 'Today'],
  preview: ['首日预览', '首日預覽', 'Day 1 preview'],
  now: ['当前站', '目前這站', 'Current stop'],
  first: ['即将开始', '即將開始', 'Up first'],
  next: ['下一站', '下一站', 'Next stop'],
  done: ['已完成', '已完成', 'Done'],
  skipped: ['已跳过', '已跳過', 'Skipped'],
  skip: ['跳过', '跳過', 'Skip'],
  markDone: ['标记完成', '標記完成', 'Mark done'],
  directions: ['地图导航', '地圖導航', 'Directions'],
  offline: ['离线阅读中 · 显示同步于 %s 的行程快照', '離線閱讀中 · 顯示同步於 %s 的行程快照', 'Offline · Showing the trip synced at %s'],
  sample: ['离线阅读中 · 本地录制示例', '離線閱讀中 · 本機錄製範例', 'Offline · Recorded sample'],
  scheduled: ['预计路程 %s 分钟', '預計路程 %s 分鐘', 'Travel time %s min'],
  recorded: ['示例路程 %s 分钟', '範例路程 %s 分鐘', 'Recorded route · %s min'],
  measured: ['腾讯地图约 %s 分钟', '騰訊地圖約 %s 分鐘', 'Tencent Maps · %s min'],
  estimated: ['直线估算约 %s 分钟', '直線估算約 %s 分鐘', 'Est. %s min in a straight line'],
  unknown: ['路程待确认，请查看地图', '路程待確認，請查看地圖', 'Travel time unknown. Check directions.'],
  depart: ['建议 %s 前出发', '建議 %s 前出發', 'Leave by %s'],
  left: ['还有 %s 分钟', '還有 %s 分鐘', '%s min to go'],
  leave: ['现在出发', '現在出發', 'Leave now'],
  catchup: ['临时有变？不用慌', '臨時有變？不用慌', 'A change of plans?'],
  protected: ['只顺延有余地的安排，保留固定时间。', '只順延有餘裕的行程，保留固定時間。', 'Only flexible stops with enough time will move.'],
  noRoom: ['没有足够的空档顺延，时间保持不变。', '沒有足夠的空檔順延，時間維持不變。', 'No room for a delay. Times are unchanged.'],
  empty: ['今天的行程已结束，好好休息。', '今天的行程已結束，好好休息。', 'That’s it for today. Enjoy your break.'],
  none: ['这天还没有安排。', '這天還沒有行程。', 'No stops planned for the day.'],
  following: ['当天其他安排', '當天其他安排', 'Other stops today'],
  local: ['示例改动已保存在本机', '範例變更已儲存在本機', 'Sample changes saved locally'],
  pending: ['已保存到本机，联网后同步', '已儲存到本機，連線後同步', 'Saved here. Will sync when online.'],
  unsaved: ['本地存储不可用，刷新会丢失未同步改动。', '本機儲存空間無法使用，重新整理將遺失未同步變更。', 'Storage unavailable. Unsynced edits will be lost on reload.'],
  syncing: ['正在同步…', '正在同步…', 'Syncing…'],
  synced: ['行程已同步', '行程已同步', 'Trip synced'],
  conflict: ['行程已有新版本。已保留本机改动，未覆盖新版本。', '行程已有新版本。已保留本機變更，未覆蓋新版本。', 'The trip has changed. Your local edits are still here.'],
  failed: ['暂未同步，稍后可以重试。', '尚未同步，稍後可以重試。', 'Could not sync yet. Try again later.'],
  discard: ['放弃本机改动，读取新版本', '放棄本機變更，讀取新版本', 'Discard local edits and reload'],
  retry: ['重新同步', '重新同步', 'Retry sync'],
} satisfies Record<string, [string, string, string]>;

export function onTripText(locale: SupportedLocale) {
  const index = locales.indexOf(locale);
  return (key: keyof typeof messages, value?: number | string) => messages[key][index].replace('%s', String(value));
}
