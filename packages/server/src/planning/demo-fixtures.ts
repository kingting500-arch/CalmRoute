import { DemoSlug, DemoSummary, NodeType, ScheduleFacts, SupportedLocale, TripSnapshot } from '@huaixu/shared';
import type { Prisma } from '@prisma/client';

type Stop = [title: string, start: string, end: string, lat: number, lng: number, metadata?: Prisma.InputJsonObject, type?: NodeType];
interface Demo {
  slug: DemoSlug;
  destination: string;
  copy: Record<SupportedLocale, [title: string, description: string]>;
  days: Array<{ stops: Stop[]; minutes: number[][] }>;
}

export const demos: Demo[] = [
  {
    slug: 'hangzhou-2d-messy', destination: '杭州',
    copy: {
      'zh-CN': ['杭州两日，赶得上高铁吗？', '西湖和断桥撞了时间，周一又遇闭馆。少走折返路，守住 17:10 的高铁。'],
      'zh-TW': ['杭州兩日，趕得上高鐵嗎？', '西湖和斷橋撞了時間，週一又遇閉館。少走回頭路，趕上 17:10 的高鐵。'],
      en: ['Two days in Hangzhou', 'Overlapping lake visits, a Monday closure and a long detour before the 17:10 train.'],
    },
    days: [
      {
        stops: [
          ['西湖湖滨公园', '09:00', '10:40', 30.2541, 120.1598, { outdoor: true }],
          ['断桥残雪', '10:00', '11:10', 30.2590, 120.1486, { outdoor: true }],
          ['浙江省博物馆（孤山馆区）', '11:15', '12:40', 30.2538, 120.1386, { closedWeekdays: [1] }],
          ['灵隐寺', '12:45', '14:45', 30.2408, 120.1013, { closeTime: '17:00' }],
          ['河坊街', '14:50', '15:50', 30.2360, 120.1695],
          ['西溪国家湿地公园', '16:00', '17:30', 30.2696, 120.0610, { outdoor: true, closeTime: '17:30' }],
        ],
        minutes: [
          [0, 15, 22, 36, 17, 48], [15, 0, 14, 30, 22, 42], [22, 14, 0, 24, 27, 38],
          [36, 30, 24, 0, 41, 25], [17, 22, 27, 41, 0, 54], [48, 42, 38, 25, 54, 0],
        ],
      },
      {
        stops: [
          ['雷峰塔', '11:00', '12:30', 30.2314, 120.1488],
          ['龙井村', '14:20', '16:30', 30.2181, 120.1004],
          ['杭州东站高铁', '17:10', '18:10', 30.2908, 120.2129,
            { locked: true, anchorKind: 'departure', bufferMinutes: 35 }, NodeType.TRANSPORT],
        ],
        minutes: [[0, 28, 43], [28, 0, 58], [43, 58, 0]],
      },
    ],
  },
  {
    slug: 'chengdu-1d-foodie', destination: '成都',
    copy: {
      'zh-CN': ['成都一日，从熊猫到夜宵', '熊猫基地、宽窄巷子、锦里、太古里连轴转。给午间留个空，晚上早点收工。'],
      'zh-TW': ['成都一日，從熊貓到宵夜', '熊貓基地、寬窄巷子、錦里、太古里連軸轉。留點時間休息，晚上早點回去。'],
      en: ['A food crawl in Chengdu', 'From the panda base to four food stops, with no break and a very late finish.'],
    },
    days: [{
      stops: [
        ['成都大熊猫繁育研究基地', '08:00', '10:30', 30.7399, 104.1451, { closeTime: '17:00' }],
        ['宽窄巷子', '10:35', '11:55', 30.6637, 104.0543],
        ['锦里古街', '12:00', '13:10', 30.6460, 104.0493],
        ['成都太古里', '13:20', '14:20', 30.6523, 104.0826],
        ['玉林路火锅', '21:10', '22:40', 30.6268, 104.0565, { openTime: '17:00' }, NodeType.DINING],
      ],
      minutes: [
        [0, 49, 56, 41, 61], [49, 0, 18, 24, 31], [56, 18, 0, 25, 17],
        [41, 24, 25, 0, 28], [61, 31, 17, 28, 0],
      ],
    }],
  },
  {
    slug: 'beijing-2d-family', destination: '北京',
    copy: {
      'zh-CN': ['北京两日，三代同行', '周一去故宫扑空，颐和园和天坛相距太远。让老人孩子少赶路。'],
      'zh-TW': ['北京兩日，三代同行', '週一去故宮撲空，頤和園和天壇相距太遠。讓長輩和孩子少趕路。'],
      en: ['Beijing with three generations', 'A Monday palace closure and a cross-city dash between two parks leave little time for rest.'],
    },
    days: [
      {
        stops: [
          ['故宫博物院', '07:30', '10:30', 39.9163, 116.3972, { closedWeekdays: [1] }],
          ['颐和园', '10:40', '13:40', 39.9999, 116.2755, { outdoor: true }],
          ['天坛公园', '13:50', '16:20', 39.8822, 116.4066, { outdoor: true }],
          ['圆明园', '16:30', '18:00', 40.0088, 116.3017, { outdoor: true }],
        ],
        minutes: [[0, 56, 30, 50], [56, 0, 76, 19], [30, 76, 0, 69], [50, 19, 69, 0]],
      },
      {
        stops: [
          ['北京动物园', '07:30', '10:30', 39.9407, 116.3376],
          ['景山公园', '10:40', '12:40', 39.9250, 116.3967],
          ['北京海洋馆', '12:50', '15:20', 39.9472, 116.3420],
        ],
        minutes: [[0, 35, 12], [35, 0, 33], [12, 33, 0]],
      },
    ],
  },
];

export function demoSummary(demo: Demo, locale: SupportedLocale): DemoSummary {
  const [title, description] = demo.copy[locale];
  return {
    slug: demo.slug, destination: demo.destination, title, description, days: demo.days.length,
    nodeCount: demo.days.reduce((count, day) => count + day.stops.length, 0),
  };
}

export function demoData(demo: Demo, userId: string, locale: SupportedLocale): Prisma.TripUncheckedCreateInput {
  // Monday and Tuesday are fixed so closure checks are independent of today's date.
  const dates = ['2026-12-14', '2026-12-15'];
  const family = demo.slug === 'beijing-2d-family';
  const nodes = demo.days.flatMap(({ stops }, day) => {
    const time = (value: string) => new Date(dates[day] + 'T' + value + ':00+08:00');
    return stops.map(([title, start, end, latitude, longitude, metadata, type]) => ({
      title, location: title, latitude, longitude, type: type ?? NodeType.ATTRACTION,
      startTime: time(start), endTime: time(end), metadata: { city: demo.destination, ...metadata },
    }));
  });
  return {
    userId, origin: 'demo', title: demo.copy[locale][0], destination: demo.destination,
    startDate: new Date(dates[0]), endDate: new Date(dates[demo.days.length - 1]),
    metadata: { planningSource: 'demo', demoSlug: demo.slug, preferredTransport: 'public',
      travelerProfile: family ? 'family' : 'friends', pace: family ? 'relaxed' : 'balanced' },
    nodes: { create: nodes.map((node, sortOrder) => ({ ...node, sortOrder })) },
  };
}

// These are fixed demo travel times, not live traffic. Match coordinates rather
// than positions so reordered visits keep their edges and edits invalidate them.
export function demoRouteFacts(snapshot: TripSnapshot): ScheduleFacts {
  const matrix: Record<string, Record<string, number>> = {};
  const demo = demos.find(item => item.destination === snapshot.destination);
  for (const { stops, minutes } of demo?.days ?? []) {
    const matches = stops.map(([, , , lat, lng]) =>
      snapshot.nodes.find(node => node.latitude === lat && node.longitude === lng));
    matches.forEach((from, i) => {
      if (!from) return;
      const row = matrix[from.id] = {} as Record<string, number>;
      matches.forEach((to, j) => { if (to && i !== j) row[to.id] = minutes[i][j]; });
    });
  }
  return { travelMinutes: matrix };
}
