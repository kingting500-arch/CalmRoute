import { useEffect, useState } from 'react';
import { Check, Minus } from 'lucide-react';
import type { OptStreamEvent, TripOptimization } from '@huaixu/shared';
import { api } from '../lib/api';
import { useLocale } from '../i18n';
import { RouteOverlaySvg } from './RouteOverlaySvg';

const stages = ['reading', 'routing', 'solving', 'ai_refining', 'verifying', 'done'] as const;

export function OptimizationProgress({ result, onDone, offline }: {
  result: TripOptimization; onDone: () => void; offline: boolean;
}) {
  const { t } = useLocale();
  const [events, setEvents] = useState(result.progress);
  const [connected, setConnected] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [attempt, retry] = useState(0);
  const terminal = result.progress.at(-1)?.stage;
  const failed = events.at(-1)?.stage === 'error';
  const current = Math.max(0, ...events.map(event => stages.findIndex(stage => stage === event.stage)));
  const active = connected && !failed && !offline && stages[current] !== 'done';
  useEffect(() => {
    setConnected(false);
    setInterrupted(false);
    if (offline || terminal === 'error' || terminal === 'done') return;
    const receive = (event: OptStreamEvent) => {
      setEvents(history => [...history.filter(item => item.stage !== event.stage), event]);
      setConnected(event.stage !== 'done' && event.stage !== 'error');
      if (event.stage === 'done') onDone();
    };
    return api.stream(result.tripId, result.id, receive, () => {
      setConnected(false);
      setInterrupted(true);
    }, setConnected);
  }, [offline, terminal, result.tripId, result.id, attempt, onDone]);

  return <section className="progress-layout" data-streaming={active}>
    <div className="surface energy-edge">
      <h2>{t('progress')}</h2>
      <ol aria-live="polite">
        {stages.map((stage, i) => {
          const skipped = events.some(event => event.stage === stage && event.skipped);
          return <li key={stage} data-complete={i < current || stages[current] === 'done'}
            aria-current={i === current && !failed ? 'step' : undefined}>
            <span>{skipped ? <Minus size={16} /> : i < current ? <Check size={16} /> : i + 1}</span>
            {t(stage)} {skipped && <small>{t('skipped')}</small>}
          </li>;
        })}
      </ol>
      {failed || interrupted ? <p role="alert">{t('error')}</p> : !connected && !offline && stages[current] !== 'done'
        && <p role="status">{t('reconnecting')}</p>}
      {!offline && interrupted && <button className="text-button" onClick={() => retry(attempt + 1)}>
        {t('retryStream')}
      </button>}
    </div>
    <div className="surface energy-edge">
      <h2>{t('routeSketch')}</h2>
      <RouteOverlaySvg before={result.beforeSnapshot.nodes} timeZone={result.beforeSnapshot.timeZone} />
    </div>
  </section>;
}
