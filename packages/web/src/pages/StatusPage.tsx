import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowUpRight, CircleCheck, CirclePause, CloudSun, MapPinned, RefreshCw, ShieldQuestion } from 'lucide-react';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { api } from '../lib/api';
import { useShell } from '../lib/pwa';
import '../styles/public.css';

export function StatusPage() {
  const { t, locale } = useLocale();
  const text = publicText(locale);
  const online = useShell(s => s.online);
  const query = useQuery({ queryKey: ['status'], queryFn: api.status, enabled: online, staleTime: 0 });
  const status = online && !query.error ? query.data : undefined;
  const hour = status?.lastHour;
  return <article className="gateway-status">
    <div className="row">
      <h1>{t('status')}</h1>
      <button className="text-button" disabled={!online || query.isFetching} onClick={() => void query.refetch()}>
        <RefreshCw size={17} />{t('refresh')}
      </button>
    </div>
    <section className="gateway-report surface" aria-live="polite">
      <div className="row">
        <h2><Activity size={21} />CharlieAPI</h2>
        {status && <strong data-configured={status.configured}>
          {status.configured ? <CircleCheck size={17} /> : <ShieldQuestion size={17} />}
          {t(status.configured ? 'configured' : 'unconfigured')}
        </strong>}
      </div>
      {!status || !hour ? <p role="status">{query.isFetching ? t('busy') : text('gatewayError')}</p> : <>
        <h3>{text('circuit')}</h3>
        <dl className="gateway-circuits">
          {(['responses', 'chat'] as const).map(key => {
            const state = status.circuitBreaker?.[key];
            const Icon = state === 'closed' ? CircleCheck : state === 'open' ? CirclePause : Activity;
            return <div key={key} data-circuit={key} data-mode={state}>
              <dt>{key === 'responses' ? 'Responses' : 'Chat'}</dt>
              <dd>{state && <Icon size={16} />}{state ? text(state) : '—'}</dd>
            </div>;
          })}
        </dl>
        <h3>{text('lastHour')}</h3>
        <dl className="metrics">
          <div><dt>{t('calls')}</dt><dd>{hour.count.toLocaleString(locale)}</dd></div>
          <div><dt>{t('success')}</dt><dd>{hour.successRate == null ? '—' : hour.successRate.toLocaleString(locale,
            { style: 'percent', maximumFractionDigits: 2 })}</dd></div>
          <div><dt>{t('latency')}</dt><dd>{hour.avgLatencyMs == null ? '—' : hour.avgLatencyMs.toLocaleString(locale,
            { maximumFractionDigits: 1 }) + ' ms'}</dd></div>
        </dl>
        {!hour.count && <p>{text('noCalls')}</p>}
        <p>{text('gatewayNote')}</p>
      </>}
    </section>
    <section className="gateway-sources surface">
      <h2>{text('sources')}</h2>
      <p>{text('attribution')}</p>
      <a href="https://lbs.qq.com/" rel="noreferrer" target="_blank">
        <MapPinned size={19} />{text('mapData')}<ArrowUpRight size={17} />
      </a>
      <a href="https://www.qweather.com/" rel="noreferrer" target="_blank">
        <CloudSun size={19} />{text('weatherData')}<ArrowUpRight size={17} />
      </a>
    </section>
  </article>;
}
