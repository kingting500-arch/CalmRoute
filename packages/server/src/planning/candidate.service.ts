import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PlanningCandidate, PlanningProfile } from '@huaixu/shared';
import { ProviderCacheService } from '../insights/provider-cache.service';
import { isAvoidedPlace, splitPlacePhrases } from './interview-policy';

/** Only user-written place phrases are searched; no local list pretends to know
 * which city attraction the user meant. Provider results remain the facts. */
export function requestedPlaceKeywords(notes: string, city: string): string[] {
  const phrases: Array<{ text: string; index: number }> = [];
  const explicit = /(?:^|[，。；;：:\n\s])(?:我|也|还)?(?:一定要去|希望去|希望看|想去|想看|想逛|要去|必去|打卡)\s*([^，。！？!?；;：:\n]{2,60})/g;
  for (const match of notes.matchAll(explicit)) phrases.push({ text: match[1], index: match.index! });
  // Common shorthand such as "杭州两天，西湖和灵隐寺" is accepted only
  // when the isolated phrase has a place-name suffix, never the entire prompt.
  for (const match of notes.matchAll(/[^，。；;：:\n]+/g)) if (!/不去|不要|不能|避开/.test(match[0])) {
    phrases.push(...splitPlacePhrases(match[0]).filter(value => !/想|要去|打卡/.test(value) && /^[\u4e00-\u9fffA-Za-z0-9·]{1,24}(?:湖|寺|园|公园|博物馆|美术馆|古镇|古街|步行街|美食街|广场|景区)$/.test(value.trim())).map(text => ({ text, index: match.index! })));
  }
  const revisionAt = (index: number) => Math.max(notes.lastIndexOf('\n', index), notes.lastIndexOf('补充：', index), notes.lastIndexOf('补充:', index));
  // The client appends new ideas as a later supplement. Preserve the original
  // order inside an idea while giving its latest supplement the search slots.
  return [...new Set(phrases.sort((a, b) => revisionAt(b.index) - revisionAt(a.index) || a.index - b.index).flatMap(phrase => splitPlacePhrases(phrase.text)).map(value => value.trim().replace(/(?:都?想(?:去|看|逛)|看看|逛逛|玩玩|打卡|为主|附近|一带|走走|散步).*$/, '').replace(/^(?:一下|一趟|一会儿)/, '').trim()).filter(value =>
    value.length >= 2 && value.length <= 24 && value !== city && value !== `${city}市`
    && !/\d|[一二三两][天日]|不要|不能|不去|随便|哪里|城市|好吃|美食$|自然$|放松|早起|累|赶路|妈妈|爸爸|父母|朋友|孩子/.test(value),
  ))].slice(0, 2);
}

function validCandidate(item: PlanningCandidate, city: string): boolean {
  return Boolean(item && typeof item.id === 'string' && item.id && typeof item.title === 'string' && item.title
    && typeof item.address === 'string' && typeof item.category === 'string' && typeof item.checkedAt === 'string' && item.city === city
    && item.source === 'tencent_map' && Number.isFinite(item.latitude) && Math.abs(item.latitude) <= 90
    && Number.isFinite(item.longitude) && Math.abs(item.longitude) <= 180);
}

@Injectable()
export class CandidateService {
  constructor(private readonly config: ConfigService, private readonly cache: ProviderCacheService) {}

  async search(profile: PlanningProfile, signal: AbortSignal): Promise<PlanningCandidate[]> {
    const key = this.config.get<string>('TENCENT_MAP_KEY');
    if (!key) return [];
    const requested = requestedPlaceKeywords(profile.notes, profile.destination).filter(name => !isAvoidedPlace(name, profile));
    const nightlifeRequested = profile.notes.split(/[，。！？!?；;\n]/).some(clause => /酒馆|酒吧|清吧|夜生活/.test(clause)
      && !/不去|不想|不要|不能|别去|避开|取消/.test(clause));
    const nightlifeKeywords = nightlifeRequested ? ['酒馆', '酒吧', ...(profile.notes.includes('清吧') ? ['清吧'] : [])] : [];
    const themed = profile.mood === 'culture' ? ['博物馆', '历史街区'] : profile.mood === 'nature' ? ['公园', '风景名胜'] : profile.mood === 'food' ? ['美食街', '特色餐厅', '历史街区'] : ['公园', '历史街区'];
    // Fetch factual nightlife candidates when mentioned. Choosing their time
    // and order belongs to the model, not a local time-of-day rule.
    // Even a slow walk or museum day can use a real meal stop along the way.
    const keywords = [...new Set([...nightlifeKeywords, ...requested, ...themed, '特色餐厅'])];
    const search = async (keyword: string) => {
      const cacheKey = this.cache.key('tencent_map', 'planning_candidates_v2', { city: profile.destination, keyword });
      const cached = await this.cache.get<PlanningCandidate[]>(cacheKey).catch(() => null);
      if (Array.isArray(cached)) return cached.filter(item => validCandidate(item, profile.destination) && !isAvoidedPlace(item.title, profile));
      const query = new URLSearchParams({ key, keyword, boundary: `region(${profile.destination},0)`, page_size: '20', page_index: '1' });
      try {
        const res = await fetch(`https://apis.map.qq.com/ws/place/v1/search?${query}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
        if (!res.ok) return [];
        const payload = await res.json() as { status?: number; data?: Array<{ id: string; title: string; address: string; category: string; location?: { lat: number; lng: number }; ad_info?: { city?: string } }> };
        if (payload.status !== 0 || !Array.isArray(payload.data)) return [];
        const candidates: PlanningCandidate[] = payload.data.slice(0, 20).filter(item =>
          typeof item.id === 'string' && typeof item.title === 'string'
          && item.ad_info?.city?.replace(/市$/, '') === profile.destination
          && Number.isFinite(item.location?.lat) && Number.isFinite(item.location?.lng)
          && Math.abs(item.location!.lat) <= 90 && Math.abs(item.location!.lng) <= 180
          && !/停车场|售票处|出入口|卫生间/.test(item.title),
        ).map(item => ({ id: item.id, title: item.title.slice(0, 80), address: String(item.address || '').slice(0, 150), category: String(item.category || ''), city: profile.destination, latitude: item.location!.lat, longitude: item.location!.lng, source: 'tencent_map', checkedAt: new Date().toISOString() }));
        await this.cache.put({ provider: 'tencent_map', requestType: 'planning_candidates_v2', cacheKey, payload: candidates, ttlMs: 6 * 3600_000 }).catch(() => undefined);
        return candidates.filter(item => !isAvoidedPlace(item.title, profile));
      } catch { return []; }
    };
    // Additional user-place searches share the existing concurrency ceiling.
    const results: PlanningCandidate[][] = Array.from({ length: keywords.length }, () => []);
    let cursor = 0;
    const worker = async () => { while (cursor < keywords.length && !signal.aborted) { const index = cursor++; results[index] = await search(keywords[index]); } };
    await Promise.all(Array.from({ length: Math.min(3, keywords.length) }, worker));
    const prioritized = results.map((items, index) => requested.includes(keywords[index]) ? [...items].sort((a, b) => Number(b.title.includes(keywords[index])) - Number(a.title.includes(keywords[index]))) : items);
    // Interleave themes so a small model input retains requested POIs, food,
    // culture and nature rather than truncating every category after the first.
    const balanced: PlanningCandidate[] = [];
    for (let index = 0; index < 20; index++) for (const items of prioritized) if (items[index]) balanced.push(items[index]);
    return [...new Map(balanced.map(item => [item.id, item])).values()].slice(0, 30);
  }
}
