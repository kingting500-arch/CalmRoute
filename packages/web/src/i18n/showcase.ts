import type { SupportedLocale, TripNode } from '@huaixu/shared';

const cities = {
  hangzhou: ['杭州', '杭州', 'Hangzhou'],
  chengdu: ['成都', '成都', 'Chengdu'],
  beijing: ['北京', '北京', 'Beijing'],
} as const;

// The keys are the original zh-CN map names in the recordings. Only translate display text.
const demoPlaces: Record<string, readonly [traditional: string, english: string]> = {
  ...Object.fromEntries(Object.values(cities).map(([name, tw, en]) => [name, [tw, en] as const])),
  西湖湖滨公园: ['西湖湖濱公園', 'West Lake Lakeside Park'],
  断桥残雪: ['斷橋殘雪', 'Broken Bridge in Winter'],
  '浙江省博物馆（孤山馆区）': ['浙江省博物館（孤山館區）', 'Zhejiang Provincial Museum (Gushan)'],
  灵隐寺: ['靈隱寺', 'Lingyin Temple'],
  河坊街: ['河坊街', 'Hefang Street'],
  西溪国家湿地公园: ['西溪國家濕地公園', 'Xixi National Wetland Park'],
  雷峰塔: ['雷峰塔', 'Leifeng Pagoda'],
  龙井村: ['龍井村', 'Longjing Village'],
  杭州东站高铁: ['杭州東站高鐵', 'High-speed train from Hangzhou East'],
  成都大熊猫繁育研究基地: ['成都大熊貓繁育研究基地', 'Chengdu Research Base of Giant Panda Breeding'],
  宽窄巷子: ['寬窄巷子', 'Kuanzhai Alleys'],
  锦里古街: ['錦里古街', 'Jinli Ancient Street'],
  成都太古里: ['成都太古里', 'Taikoo Li Chengdu'],
  玉林路火锅: ['玉林路火鍋', 'Hot pot on Yulin Road'],
  故宫博物院: ['故宮博物院', 'Palace Museum'],
  颐和园: ['頤和園', 'Summer Palace'],
  天坛公园: ['天壇公園', 'Temple of Heaven Park'],
  圆明园: ['圓明園', 'Old Summer Palace'],
  北京动物园: ['北京動物園', 'Beijing Zoo'],
  景山公园: ['景山公園', 'Jingshan Park'],
  北京海洋馆: ['北京海洋館', 'Beijing Aquarium'],
};

export function demoPlace(name: string, locale: SupportedLocale) {
  if (locale === 'zh-CN') return name;
  return demoPlaces[name]?.[locale === 'zh-TW' ? 0 : 1] ?? name;
}

export function demoStops(nodes: TripNode[], locale: SupportedLocale) {
  return nodes.map(node => ({ ...node, title: demoPlace(node.title, locale) }));
}

// Demo descriptions embed original map labels. Replace longer names before city names.
const names = Object.keys(demoPlaces).sort((a, b) => b.length - a.length);
export function demoDescription(text: string, locale: SupportedLocale) {
  return names.reduce((line, name) => line.replaceAll(name, demoPlace(name, locale)), text);
}

export const showcaseMessages = {
  ...cities,
  demoHangzhou: ['体验示例：杭州两日踩坑版', '體驗範例：杭州兩日踩坑版', 'Try a busy weekend in Hangzhou'],
  demoDay: ['第{{n}}天', '第{{n}}天', 'D{{n}}'],
  recordedPreview: ['{{city}} · 录制预览', '{{city}} · 錄製預覽', '{{city}} · Recorded preview'],
  recordedScores: ['评分取自录制时的版本，当前评分可能不同。', '評分取自錄製時的版本，目前評分可能不同。', 'Scores were recorded with an earlier version and may differ today.'],
  demoLinks: ['更多示例', '更多範例', 'More samples'],
  chengduTrip: ['成都美食一日', '成都美食一日', 'Chengdu food tour'],
  beijingTrip: ['北京亲子两日', '北京親子兩日', 'Beijing with kids'],
  openVerified: ['查看核验结果', '查看核對結果', 'See verified results'],
  previousStart: ['原定 {{time}}', '原訂 {{time}}', 'Was {{time}}'],
  routeSketch: ['路线草图', '路線草圖', 'Route sketch'],
  routeUnavailable: ['地点坐标不足，暂时无法连成路线。', '地點座標不足，暫時無法連成路線。', 'Too few mapped stops to draw this route.'],
  routeOriginal: ['红色虚线按原行程顺序连接各站。', '紅色虛線依原行程順序連接各站。', 'The dashed red line follows the original route.'],
  routeHint: ['绿色实线为优化路线，虚线为原路线。', '綠色實線為調整後的路線，虛線為原路線。', 'The green line shows the revised route. Dashes show the original.'],
  beforeTitle: ['原行程', '原行程', 'Original itinerary'],
  afterTitle: ['从容方案', '從容方案', 'Revised itinerary'],
  changes: ['仅看变化', '只看變動', 'Changes'],
  overlayAndChanges: ['路线叠加与逐条变更', '路線疊圖與逐項變動', 'Routes and changes'],
  scoreFull: ['舒适度', '舒適度', 'Comfort Score'],
  blockedFull: ['阻断级坑点', '阻斷級問題', 'Blocking issues'],
  travelFull: ['总通勤时长', '總交通時間', 'Travel time'],
  backtrack: ['回头路指数', '回頭路指數', 'Backtracking'],
  cleared: ['全部消除', '已全部排除', 'All resolved'],
  remaining: ['剩余 {{n}} 个', '剩餘 {{n}} 個', '{{n}} left'],
  proofTitle: ['优化证据', '最佳化證據', 'Calm Proof'],
  eased: ['消除 {{n}} 处冲突，省下 {{minutes}} 分钟', '排除 {{n}} 處衝突，省下 {{minutes}} 分鐘', '{{n}} conflicts resolved, {{minutes}} min saved'],
  easedOne: ['消除 1 处冲突，省下 {{minutes}} 分钟', '排除 1 處衝突，省下 {{minutes}} 分鐘', '1 conflict resolved, {{minutes}} min saved'],
  calm: ['行程已很从容，无需强行调整', '行程已很從容，無需強行調整', 'Your trip already has room to breathe. No changes needed.'],
  noGain: ['未找到更好的方案，已保留原行程。', '未找到更好的方案，已保留原行程。', 'No verified improvement. Your original trip is unchanged.'],
  methodAiMap: ['AI + 腾讯地图验证', 'AI + 騰訊地圖驗證', 'AI + Tencent Maps verification'],
  methodAi: ['AI 方案 · 已核验时间安排', 'AI 方案 · 已核對時間安排', 'AI plan · Schedule verified'],
  methodSolver: ['确定性求解器优化', '確定性求解器最佳化', 'Deterministic solver'],
  methodSkipped: ['确定性求解器优化 · AI 暂不可用', '確定性求解器最佳化 · AI 暫時無法使用', 'Deterministic solver · AI unavailable'],
  methodDemo: ['示例录制 · 非实时', '範例錄製 · 非即時', 'Recorded demo · Not live'],
  methodSample: ['示例行程 · 固定路程时间', '範例行程 · 固定交通時間', 'Sample trip · Recorded travel times'],
  coverage: ['路线矩阵覆盖率 {{ratio}}', '路線矩陣涵蓋率 {{ratio}}', 'Route matrix coverage {{ratio}}'],
  weatherStatus: ['和风天气预报 · {{state}}', '和風天氣預報 · {{state}}', 'QWeather forecast · {{state}}'],
  weather_complete: ['已覆盖', '已涵蓋', 'Complete'],
  weather_partial: ['部分覆盖', '部分涵蓋', 'Partial'],
  weather_cached: ['缓存', '快取', 'Cached'],
  weather_not_requested: ['未查询', '未查詢', 'Not requested'],
  weather_not_configured: ['未配置', '未設定', 'Not configured'],
  weather_unavailable: ['暂不可用', '暫時無法使用', 'Unavailable'],
  weather_timeout: ['查询超时', '查詢逾時', 'Timed out'],
  checkHours: ['营业与预约：出发前请核对', '營業與預約：出發前請核對', 'Check hours and bookings before you go'],
  op_move: ['调序', '調序', 'Reorder'],
  op_retime: ['改时', '調時', 'Retime'],
  keepSlot: ['保留时段', '保留時段', 'Keep time'],
  op_insert: ['新增', '新增', 'Add'],
  op_to_backup: ['移至备选', '移至備選', 'Move to backup'],
  movingToBackup: ['将移至备选', '將移至備選', 'Moving to Backup'],
  backupReassurance: ['会保存在备选清单，接受后可撤销。', '會保存在備選清單，接受後可復原。', 'Saved in Backup. Undo after accepting.'],
  reviewChanges: ['查看变更', '查看變動', 'Review changes'],
  backupSavedOne: ['1 个地点已存入备选', '1 個地點已存入備選', '1 stop saved in Backup'],
  backupSaved: ['{{n}} 个地点已存入备选', '{{n}} 個地點已存入備選', '{{n}} stops saved in Backup'],
  viewBackup: ['查看备选', '查看備選', 'View backup'],
  op_replace: ['替换', '替換', 'Replace'],
  op_set_pace: ['调整节奏', '調整步調', 'Change pace'],
  pace_relaxed: ['舒缓', '舒緩', 'Relaxed'],
  pace_balanced: ['均衡', '均衡', 'Balanced'],
  pace_packed: ['紧凑', '緊湊', 'Packed'],
  moveBefore: ['排在「{{place}}」之前', '排在「{{place}}」之前', 'Before {{place}}'],
  moveAfter: ['排在「{{place}}」之后', '排在「{{place}}」之後', 'After {{place}}'],
  restSlot: ['休息留白', '休息留白', 'Break'],
  overlap: ['重叠 {{n}} 分钟', '重疊 {{n}} 分鐘', '{{n}} min overlap'],
  proofCount: ['{{n}} 项变更', '{{n}} 項變動', '{{n}} changes'],
  selectedCount: ['已选 {{selected}} / {{total}} 项', '已選 {{selected}} / {{total}} 項', '{{selected}} / {{total}} selected'],
  selectionHint: ['指标按勾选项重新核验，时间线和路线图保留完整方案。', '指標依勾選項目重新核對，時間軸和路線圖保留完整方案。', 'Figures reflect your selection. The timelines and map show the full proposal.'],
  retryPreview: ['重试核验', '重試核對', 'Retry verification'],
  renewProof: ['此方案缺少核验数据，请返回行程重新优化。', '此方案缺少核對資料，請回到行程重新調整。', 'Verification data is missing. Reopen the trip to optimize it again.'],
  applyChanges: ['接受并更新行程', '接受並更新行程', 'Accept and update trip'],
  keep: ['保留原行程', '保留原行程', 'Keep original'],
  rechecking: ['正在重新核验…', '正在重新核對…', 'Rechecking…'],
  conflict: ['所选变更未通过核验，请重新选择。', '所選變動未通過核對，請重新選擇。', 'These changes failed verification. Try a different selection.'],
  staleTrip: ['行程已变更，请回到行程重新优化。', '行程已變動，請回到行程重新調整。', 'This trip changed. Reopen it to optimize again.'],
  applied: ['行程已更新', '行程已更新', 'Trip updated'],
  undone: ['已恢复原行程', '已恢復原行程', 'Original trip restored'],
  undo: ['撤销', '復原', 'Undo'],
  retryStream: ['重新连接', '重新連線', 'Reconnect'],
  progress: ['正在优化行程', '正在調整行程', 'Optimizing your trip'],
  reconnecting: ['连接中…', '連線中…', 'Connecting…'],
} as const;
