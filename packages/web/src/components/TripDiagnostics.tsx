import { useState } from 'react';
import { AlertTriangle, ArrowRight, ChevronDown, CircleAlert, Info, Radar, RefreshCw, ShieldCheck } from 'lucide-react';
import { useLocale } from '../i18n';
import { demoPlace } from '../i18n/showcase';
import { gap, type Diagnosis, type Issue } from '../lib/workbench';
import { COMFORT_WEIGHTS, transferBuffer } from '@huaixu/shared';

const sections = ['wbFeasible', 'wbLoad', 'wbTempo', 'wbRest', 'wbMeals', 'wbWeather'];

function ComfortGauge({ report }: { report: Diagnosis }) {
  const { t } = useLocale();
  const { score, bars } = report;
  const [expanded, expand] = useState(true);
  return <section className="wb-gauge">
    <button aria-expanded={expanded} onClick={() => expand(!expanded)} aria-label={t('wbComfort')}>
      <span className="wb-ring" style={{ background: 'conic-gradient(' + ((score ?? 0) < 60 ? 'var(--risk-warning)' : 'var(--brand-pine)')
        + ' ' + (score ?? 0) + '%, var(--border-hairline) 0)' }}>
        <b>{score ?? '—'}</b>
      </span>
      <span>{t('wbComfortTitle')}<small>{t('wbComfort')}</small></span>
      <ChevronDown size={18} />
    </button>
    {expanded && <div className="wb-bars" title={t('wbGaugeHint')} aria-label={t('wbGaugeHint')} role="group">
      {bars.map((value, i) => <div key={sections[i]}>
        <span>{t(sections[i])} {COMFORT_WEIGHTS[i]}%</span>
        <b>{value ?? '—'}</b>
        <div className="wb-track"><div data-low={value != null && value < 60} style={{ width: (value ?? 0) + '%' }} /></div>
      </div>)}
    </div>}
  </section>;
}

const labels = { blocking: 'wbBlocking', warning: 'wbWarning', tip: 'wbTip' };
const sources = { rules: 'wbRules', map: 'wbMap', weather: 'QWeather', ai: 'AI' };

function Risk({ item, report, select, fix, disabled }: {
  item: Issue; report: Diagnosis; select: (id: string) => void; fix: (id: string) => void; disabled: boolean;
}) {
  const { t, locale } = useLocale();
  const { severity, category, nodeIds, source } = item;
  const Icon = severity === 'blocking' ? CircleAlert : severity === 'warning' ? AlertTriangle : Info;
  const nodes = nodeIds.flatMap(id => report.snapshot.nodes.find(n => n.id === id) ?? []);
  const [a, b] = nodes;
  const interval = a && b ? gap(a, b) : 0;
  const leg = a && b ? report.leg(a, b) : undefined;
  const timeRisk = ['insufficient_commute', 'missed_deadline', 'missing_buffer'].includes(category);
  const buffer = timeRisk && b ? transferBuffer(b, 'before') : 0;
  const shift = item.fix?.action?.params?.shiftMinutes;
  const provider = source === 'map' && report.demo ? 'wbSample' : sources[source];
  return <li className="wb-risk" data-severity={severity}>
    <div className="wb-risk-head">
      <Icon size={16} /><strong>{t('wb_' + category)}</strong>
      <span>{t(labels[severity])} · {t(provider)}</span>
    </div>
    <p>{item.date && item.date.slice(5).replace('-', '/') + ' · '}
      {nodes.slice(0, 3).map(n => n.title).join(' → ')}{nodes.length > 3 && '…'}
      {!a && (report.demo ? demoPlace(report.snapshot.destination ?? '', locale) : report.snapshot.destination)}
      {category === 'time_overlap' && interval < 0 && ' · ' + t('wbOverlap', { n: -interval })}
      {timeRisk && b && <> · {t('wbGap', { n: interval })}
        {leg?.minutes != null && ' · ' + t('wbLeg', { n: leg.minutes })}
        {buffer > 0 && ' · ' + t('wbBuffer', { n: buffer })}</>}
    </p>
    {item.fix ? <button className="wb-fix" disabled={disabled} data-testid="insight-apply"
      onClick={() => fix(item.fix!.id)}>
      <ShieldCheck size={16} />{typeof shift === 'number' ? t('wbShift', { n: shift }) : t('wbFix')}
    </button> : a && <button className="wb-locate" onClick={() => select((timeRisk ? b : a)?.id ?? a.id)}
      aria-label={t('wbShow') + ' · ' + a.title}><ArrowRight size={17} /></button>}
  </li>;
}

export function TripDiagnostics({ report, select, fix, disabled, refresh, refreshing, local }: {
  report: Diagnosis; select: (id: string) => void; fix: (id: string) => void; disabled: boolean;
  refresh: () => void; refreshing: boolean; local: boolean;
}) {
  const { t } = useLocale();
  return <div className="wb-scroll wb-diagnosis">
    <ComfortGauge report={report} />
    <div className="wb-radar-title">
      <h2><Radar size={19} />{t('wbRadar')} · {report.issues.length}</h2>
      {!report.demo && <button aria-label={t('wbData')} title={t('wbData')} onClick={refresh} disabled={refreshing || disabled}>
        <RefreshCw size={16} />{refreshing && t('busy')}
      </button>}
    </div>
    {local && <p role="status">{t('wbOfflineFacts')}</p>}
    {!report.issues.length && <p>{t('wbNoIssue')}</p>}
    <ol>{report.issues.map((item, i) => <Risk key={i} item={item} report={report}
      select={select} fix={fix} disabled={disabled} />)}</ol>
  </div>;
}
