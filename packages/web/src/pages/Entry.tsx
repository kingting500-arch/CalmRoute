import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ImportDraft, PlanningJobView, PlanningSessionView } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { api } from '../lib/api';
import { completeDiagnosis } from '../lib/pwa';

function useOpenTrip() {
  const cache = useQueryClient();
  const navigate = useNavigate();
  return (id: string) => {
    void cache.invalidateQueries({ queryKey: ['trips'] });
    navigate('/trips/' + id);
  };
}

export function ImportPage() {
  const { t } = useLocale();
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<ImportDraft>();
  const openTrip = useOpenTrip();
  const submit = useMutation({
    mutationFn: async (values: FormData) => {
      if (!draft) return setDraft(await api.extract(text));
      const rows = draft.rows.map((row, index) => {
        const title = String(values.get('title' + index)).trim();
        return {
          dayIndex: row.dayIndex, type: row.type, title,
          start: String(values.get('start' + index)), end: String(values.get('end' + index)),
          isLocked: values.has('lock' + index),
          ...(title === row.title ? { latitude: row.latitude, longitude: row.longitude } : {}),
        };
      });
      const { trip } = await api.commit({ draftId: draft.draftId, startDate: String(values.get('date')), rows });
      completeDiagnosis();
      openTrip(trip.id);
    },
  });
  return <form className="sheet surface" onSubmit={event => {
    event.preventDefault();
    submit.mutate(new FormData(event.currentTarget));
  }}>
    <h1>{t('check')}</h1>
    {!draft ? <label>{t('source')}
      <textarea required maxLength={6000} value={text} onChange={e => setText(e.target.value)} placeholder={t('paste')} />
    </label> : <>
      <p>{t('review')}</p>
      <label>{t('date')}<input name="date" type="date" required /></label>
      {draft.rows.map((row, i) => <fieldset key={i}>
        <legend>{t('day', { n: row.dayIndex })} · {row.quote}</legend>
        <input name={'title' + i} defaultValue={row.title} required maxLength={120} aria-label={t('stop')} />
        <div className="options">
          <input name={'start' + i} defaultValue={row.start} type="time" required aria-label={t('startTime')} />
          <input name={'end' + i} defaultValue={row.end} required pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00" aria-label={t('endTime')} />
          <label><input name={'lock' + i} type="checkbox" defaultChecked={row.isLocked} /> {t('fixed')}</label>
        </div>
        {(row.timeEstimated || row.confidence === 'low') && <p>
          {[row.timeEstimated && t('estimated'), row.confidence === 'low' && t('verify')].filter(Boolean).join(' · ')}
        </p>}
      </fieldset>)}
      <button type="button" className="text-button" disabled={submit.isPending} onClick={() => setDraft(undefined)}>{t('edit')}</button>
    </>}
    <button className="action" disabled={submit.isPending || !text.trim() || draft?.rows.length === 0}>
      {t(submit.isPending ? 'busy' : draft ? 'create' : 'extract')}
    </button>
    {submit.isError && <p role="alert">{t('unavailable')}</p>}
  </form>;
}

async function waitForPlan(initial: PlanningJobView) {
  let job = initial;
  while (job.status === 'queued' || job.status === 'running') {
    await new Promise(resolve => setTimeout(resolve, 1500));
    job = await api.job(job.id);
  }
  if (job.kind === 'generate' && !job.session?.draft) throw new Error('Generation failed');
  return job.session ?? api.plan(job.sessionId);
}

export function PlanPage() {
  const { t } = useLocale();
  const [session, setSession] = useState<PlanningSessionView>();
  const [prompt, setPrompt] = useState('');
  const openTrip = useOpenTrip();
  const question = session?.question;
  const draft = session?.draft;
  const submit = useMutation({
    mutationFn: async (value: string) => {
      if (!session) {
        const created = await api.createPlan(prompt);
        setSession(created.job ? await waitForPlan(created.job) : created);
      } else if (draft) {
        const result = await api.adopt(session.id, session.draftVersion, value);
        if (result.tripId) openTrip(result.tripId);
      } else if (question && question.id !== 'confirm') {
        setSession(await api.answer(session.id, session.version, question.id, value));
      } else {
        setSession(await waitForPlan(await api.generate(session.id, session.version)));
      }
    },
  });

  return <form className="sheet surface" onSubmit={event => {
    event.preventDefault();
    submit.mutate(String(new FormData(event.currentTarget).get('date') ?? ''));
  }}>
    <h1>{t('plan')}</h1>
    {!session && <textarea required maxLength={1200} aria-label={t('plan')} placeholder={t('prompt')}
      value={prompt} onChange={event => setPrompt(event.target.value)} />}
    {session && <p>{prompt}</p>}
    {question && <section>
      <h2>{t(question.id)}</h2>
      <div className="options">{question.options.map(({ value }) => value === 'fixed'
        ? <Link key={value} className="text-button" to="/import">{t('lockedHint')}</Link>
        : <button type="button" key={value} disabled={submit.isPending} onClick={() => submit.mutate(value)}>
          {question.id === 'constraints' ? t('flexible') : ['destination', 'duration'].includes(question.id) ? value : t(value)}
        </button>)}</div>
    </section>}
    {draft && <section><h2>{draft.title}</h2>{draft.items.map(item => <p key={item.id}>
      {t('day', { n: item.dayIndex })} · {item.start}–{item.end} · {item.title}
    </p>)}</section>}
    {(draft || question?.id === 'dates') && <label>{t('date')}
      <input type="date" name="date" required defaultValue={session?.profile.startDate ?? ''} />
    </label>}
    {(!question || question.id === 'dates') && <button className="action" disabled={submit.isPending || !prompt.trim()}>
      {t(draft ? 'create' : session?.ready ? 'generate' : 'next')}
    </button>}
    {session && <button type="button" className="text-button" disabled={submit.isPending}
      onClick={() => { setSession(undefined); submit.reset(); }}>{t('edit')}</button>}
    {submit.isPending && <p role="status">{t('busy')}</p>}
    {submit.isError && <p role="alert">{t('unavailable')}</p>}
  </form>;
}
