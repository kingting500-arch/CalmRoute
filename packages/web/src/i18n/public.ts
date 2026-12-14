import type { SupportedLocale } from '@huaixu/shared';
import { locales } from './locale';

const messages = {
  zoomIn: ['放大', '放大', 'Zoom in'],
  zoomOut: ['缩小', '縮小', 'Zoom out'],
  fitRoute: ['查看完整路线', '檢視完整路線', 'Fit route'],
  mapView: ['地图视图', '地圖檢視', 'Map view'],
  schematicView: ['路线示意图', '路線示意圖', 'Schematic view'],
  tileAttribution: ['底图来源', '底圖來源', 'Map tile attribution'],
  tileCredits: ['© OSM © CARTO', '© OSM © CARTO', '© OSM © CARTO'],
  measured: ['腾讯地图实测完整', '騰訊地圖實測完整', 'Tencent Maps · All legs verified'],
  estimated: ['直线估算 · 低置信', '直線估算 · 低可信度', 'Straight-line estimate · Low confidence'],
  mixed: ['部分路段按直线估算', '部分路段依直線估算', 'Some legs use straight-line estimates'],
  schematic: ['按行程顺序示意，不代表实际方位', '依行程順序示意，不代表實際方位', 'Stop order only · Not to scale'],
  missing: ['未定位的站点未连线', '未定位的景點未連線', 'Unmapped stops are not connected'],
  noLegs: ['暂无可核对的路段', '暫無可核對的路段', 'No legs to verify'],
  detour: ['折返或长转场', '折返或長途移動', 'Detour or long transfer'],
  tencent: ['腾讯地图', '騰訊地圖', 'Tencent Maps'],
  amap: ['高德地图', '高德地圖', 'Amap'],
  public: ['公开旅行手册', '公開旅行手冊', 'Shared travel guide'],
  latest: ['最近一次优化对比', '最近一次最佳化比較', 'Latest comparison'],
  noProof: ['这份行程还没有优化对比。', '這份行程尚無最佳化比較。', 'No comparison is available for this trip yet.'],
  forkFailed: ['暂时无法复制行程，请稍后重试。', '暫時無法複製行程，請稍後再試。', 'Could not copy the trip. Please try again.'],
  timeline: ['每日行程', '每日行程', 'Daily itinerary'],
  emptyDay: ['这天还没有安排。', '這天還沒有行程。', 'No stops planned for this day.'],
  gatewayNote: ['这里显示已有调用记录，刷新不会发起 AI 请求。', '這裡顯示既有呼叫紀錄，重新整理不會發出 AI 請求。', 'These figures come from recorded calls. Refreshing does not call the AI.'],
  gatewayError: ['暂时无法获取网关状态。', '暫時無法取得閘道狀態。', 'Gateway status is unavailable.'],
  circuit: ['熔断器状态', '斷路器狀態', 'Circuit breakers'],
  closed: ['关闭 · 允许请求', '關閉 · 允許請求', 'Closed · Accepting requests'],
  open: ['开启 · 暂停请求', '開啟 · 暫停請求', 'Open · Requests paused'],
  'half-open': ['半开 · 尝试恢复', '半開 · 嘗試恢復', 'Half-open · Testing recovery'],
  sources: ['行程数据来源', '行程資料來源', 'Trip data providers'],
  attribution: ['具体覆盖情况以每份行程的核验结果为准。', '實際涵蓋範圍請以各行程的核對結果為準。', 'Check each trip for actual coverage.'],
  mapData: ['腾讯位置服务 · 地点与路程', '騰訊位置服務 · 地點與路程', 'Tencent Maps · Places and routes'],
  weatherData: ['和风天气 QWeather · 天气预报', '和風天氣 QWeather · 天氣預報', 'QWeather · Forecasts'],
  lastHour: ['最近一小时', '最近一小時', 'Last hour'],
  noCalls: ['这段时间内没有调用记录。', '這段期間沒有呼叫紀錄。', 'No calls recorded in this period.'],
} satisfies Record<string, [string, string, string]>;

export function publicText(locale: SupportedLocale) {
  const index = locales.indexOf(locale);
  return (key: keyof typeof messages) => messages[key][index];
}
