import { NodeType, type PitfallCategory, type PreferredTransport, type SupportedLocale } from '@huaixu/shared';
import type { Prisma } from '@prisma/client';
import type { TripWithNodes } from '../src/analysis/analysis.service';

export interface GoldenScenario {
  id: string;
  name: string;
  trip: TripWithNodes;
  pace: 'balanced' | 'relaxed';
  expected: PitfallCategory[];
  weather?: boolean;
  comparePace?: boolean;
  calm?: boolean;
}

// Local calendar time and GCJ-02 map coordinates. Fixed coordinates isolate
// routing from geocoding, which the separate paste cases exercise end to end.
type Visit = [title: string, start: string, end: string, latitude: number, longitude: number,
  type?: NodeType, metadata?: Prisma.JsonObject];
type Options = Pick<GoldenScenario, 'weather' | 'comparePace' | 'calm'> & {
  transport?: PreferredTransport;
  pace?: GoldenScenario['pace'];
  start?: string;
};

function plusDays(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Pass one Asia/Shanghai calendar date to keep every case on the same forecast horizon. */
export function goldenSet(today: string): GoldenScenario[] {
  const monday = plusDays(today, (8 - new Date(today).getUTCDay()) % 7);
  const { ATTRACTION, TRANSPORT, DINING, ACCOMMODATION } = NodeType;
  function scenario(id: string, destination: string, name: string, expected: PitfallCategory[],
    days: Visit[][], options: Options = {}): GoldenScenario {
    const { start = today, transport = 'drive', pace = 'balanced', ...checks } = options;
    const date = new Date(start);
    const nodes: TripWithNodes['nodes'] = [];
    days.forEach((visits, day) => {
      const at = (clock: string) => new Date(plusDays(start, day) + 'T' + clock + ':00+08:00');
      for (const [title, from, to, latitude, longitude, type = ATTRACTION, metadata] of visits) {
        nodes.push({
          id: id + '-' + (nodes.length + 1), tripId: id, sortOrder: nodes.length, title, type,
          startTime: at(from), endTime: at(to), location: title, latitude, longitude, notes: '',
          metadata: { city: destination, ...metadata }, createdAt: date, updatedAt: date,
        });
      }
    });
    return {
      id, name, pace, expected, ...checks,
      trip: {
        id, userId: 'eval', title: name, destination, nodes, startDate: date,
        endDate: new Date(plusDays(start, days.length - 1)), timeZone: 'Asia/Shanghai',
        origin: 'custom', metadata: { pace, preferredTransport: transport }, revision: 1, status: 'draft',
        shareToken: null, shareExpiresAt: null, coverImage: '', comfortScore: null, createdAt: date, updatedAt: date,
      },
    };
  }

  const departure = (bufferMinutes: number) => ({ isLocked: true, anchorKind: 'departure', bufferMinutes });
  return [
    scenario('G01', '杭州', '灵隐与岳庙撞时', ['time_overlap'], [[
      ['灵隐寺', '09:00', '10:45', 30.24015, 120.10166],
      ['岳王庙', '10:15', '11:45', 30.25235, 120.13429],
    ]]),
    scenario('G02', '成都', '熊猫基地夹在市中心两站之间', ['backtracking', 'insufficient_commute'], [[
      ['宽窄巷子', '09:30', '10:30', 30.66331, 104.05537],
      ['成都大熊猫繁育研究基地', '10:40', '12:40', 30.73362, 104.14561],
      ['成都市人民公园', '12:50', '14:20', 30.65755, 104.05857],
    ]]),
    scenario('G03', '北京', '离开天坛时高铁已经发车', ['missed_deadline'], [[
      ['天坛公园', '12:00', '14:00', 39.88214, 116.40656],
      ['北京南站高铁', '14:00', '15:30', 39.86503, 116.37885, TRANSPORT, departure(45)],
    ]]),
    scenario('G04', '上海', '豫园到浦东机场只留五分钟', ['missed_deadline'], [[
      ['豫园', '12:20', '13:50', 31.22711, 121.49206],
      ['上海浦东国际机场航班', '13:55', '16:05', 31.14427, 121.80737, TRANSPORT, departure(100)],
    ]]),
    scenario('G05', '西安', '到站后没有留足进站时间', ['missing_buffer'], [[
      ['西安城市运动公园', '09:00', '10:30', 34.35186, 108.94168],
      ['西安北站高铁', '11:20', '12:55', 34.37662, 108.93828, TRANSPORT, departure(60)],
    ]]),
    scenario('G06', '苏州', '周一闭馆，保留园林游览', ['attraction_closed'], [[
      ['苏州博物馆', '09:30', '11:00', 31.32459, 120.62704, ATTRACTION, { closedWeekdays: [1] }],
      ['拙政园', '11:30', '13:00', 31.32583, 120.62975],
      ['狮子林', '14:00', '15:00', 31.32176, 120.62944],
    ]], { start: monday }),
    scenario('G07', '南京', '首日近九小时，次日仅一站', ['day_overload', 'no_break', 'time_overlap'], [
      [
        ['中山陵景区', '08:30', '11:30', 32.06428, 118.84873],
        ['夫子庙秦淮风光带', '11:15', '14:00', 32.02054, 118.78851],
        ['玄武湖公园', '13:50', '16:50', 32.07415, 118.79709],
      ],
      [['老门东', '10:00', '11:00', 32.01143, 118.78791]],
    ]),
    scenario('G08', '重庆', '混合交通赶不上酒店入住', ['time_overlap'], [[
      ['磁器口古镇', '14:00', '16:30', 29.58155, 106.44955],
      ['重庆解放碑威斯汀酒店', '16:15', '17:00', 29.55731, 106.58045, ACCOMMODATION, { isLocked: true }],
    ]], { transport: 'mixed' }),
    // The adverse-weather warning is conditional on the returned forecast.
    // The overlap still needs repairing on a clear day.
    scenario('G09', '广州', '露天登山与公园行程', ['time_overlap'], [[
      ['白云山南门', '09:00', '11:30', 23.15867, 113.29551, ATTRACTION, { outdoor: true }],
      ['越秀公园', '11:15', '12:45', 23.14152, 113.26021, ATTRACTION, { outdoor: true }],
    ]], { weather: true, start: plusDays(today, 1) }),
    scenario('G10', '广州', '广州到佛山再折回广州', ['backtracking', 'insufficient_commute'], [[
      ['陈家祠', '09:30', '10:30', 23.12591, 113.24664],
      ['佛山祖庙', '10:40', '12:10', 23.02724, 113.11214, ATTRACTION, { city: '佛山' }],
      ['沙面岛', '12:20', '13:30', 23.10871, 113.23989],
    ]]),
    scenario('G11', '武汉', '两天都挤掉转场时间', ['time_overlap', 'insufficient_commute'], [
      [
        ['黄鹤楼', '09:00', '10:30', 30.54442, 114.30228],
        ['东湖听涛景区', '10:15', '11:45', 30.56325, 114.37284],
      ],
      [
        ['古德寺', '09:30', '10:30', 30.61743, 114.30849],
        ['江汉路步行街', '10:30', '11:30', 30.58178, 114.28846],
      ],
    ], { pace: 'relaxed', comparePace: true }),
    scenario('G12', '上海', '静安寺、预约午餐与外滩慢游', [], [[
      ['静安寺', '09:00', '10:00', 31.22311, 121.44506],
      ['杏花楼总店', '12:30', '13:30', 31.23316, 121.48069, DINING, { isLocked: true }],
      ['外滩', '15:30', '16:45', 31.23976, 121.49001],
    ]], { calm: true }),
  ];
}

// Independent requests against G12. Each must keep the lunch reservation.
export const adjustments: { locale: SupportedLocale; text: string }[] = [
  { locale: 'zh-CN', text: '轻松一点' },
  { locale: 'zh-TW', text: '下午輕鬆點' },
  { locale: 'en', text: 'Leave an hour later.' },
];

export const pastes = [
  {
    id: 'P01', destination: '杭州', expected: ['灵隐寺', '雷峰塔', '断桥残雪'],
    windows: ['1 09:00-10:30', '1 10:10-11:10', '1 11:20-12:00'],
    text: 'D1：09:00-10:30 灵隐寺 → 10:10-11:10 雷峰塔\n  11:20-12:00 断桥残雪',
  },
  {
    id: 'P02', destination: '成都', expected: ['成都大熊猫繁育研究基地', '宽窄巷子', '锦里古街'],
    windows: ['1 08:30-10:30', '1 10:20-11:10', '1 11:15-12:30'],
    text: '第一天\n1、08:30至10:30 成都大熊猫繁育研究基地\n2、10:20至11:10 宽窄巷子\n3、11:15至12:30 锦里古街',
  },
  {
    id: 'P03', destination: '上海', expected: ['上海野生动物园', '东方明珠', '上海外滩'],
    windows: ['1 09:30-12:00', '1 11:45-13:15', '2 10:00-11:00'],
    text: 'Day 1  09：30～12：00 上海野生动物园，11：45～13：15 东方明珠\nDay 2  10：00～11：00 上海外滩',
  },
];
