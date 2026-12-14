import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpLeft, CalendarDays, Check, ChevronDown, Feather, LockKeyhole, Plus, X } from 'lucide-react';
import { dayKey, type PlanDraft, type PlanningJobView, type PlanningProfile, type PlanningQuestion, type PlanningSessionView } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { api, ApiError } from '../lib/api';
import lake from '../assets/v2/thumb-lake.jpg';
import meal from '../assets/v2/thumb-meal.jpg';
import street from '../assets/v2/thumb-street.jpg';
import '../styles/entry.css';
import '../styles/plan.css';

const examples = [['prompt', lake], ['planChengdu', meal], ['planBeijing', street]] as const;
const cityKeys = new Map([['杭州', 'hangzhou'], ['成都', 'chengdu'], ['北京', 'beijing'], ['苏州', 'planSuzhou'], ['上海', 'planShanghai']]);
// The scheduler's fallback labels are fixed Chinese strings. Keep place and booking names intact.
const fallbackLabels = new Map([
  ['从住处附近慢慢出发', 'planNearby'], ['午餐 · 自由选择', 'planLunch'],
  ['午后休息', 'planRest'], ['留给喜欢的街巷', 'planWander'], ['地点间转场缓冲', 'planTransfer'],
]);
const pending = (job: PlanningJobView) => job.status === 'queued' || job.status === 'running';

// Terminal job reads embed the updated session. The initial generate response may omit it.
async function finishJob(job: PlanningJobView) {
  const updated = job.session ?? await api.plan(job.sessionId);
  return updated.job && updated.job.id !== job.id ? updated : { ...updated, job };
}

function usePlanner(prompt: string) {
  const { locale } = useLocale();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [session, setSession] = useState<PlanningSessionView>();
  const active = session?.job && pending(session.job) ? session.job : undefined;
  const poll = useQuery({
    queryKey: ['planning-job', active?.id],
    enabled: !!active,
    queryFn: async () => {
      const job = await api.job(active!.id);
      return pending(job) ? null : finishJob(job);
    },
    refetchInterval: query => query.state.data === null && !query.state.error ? 1500 : false,
  });
  useEffect(() => {
    if (poll.data) setSession(poll.data);
  }, [poll.data]);

  // Retrying a lost response must not consume another generation.
  const key = useRef<{ input: string; id: string }>();
  function acceptSession(next: PlanningSessionView) {
    key.current = undefined;
    if (next.adoptedTripId) {
      void cache.invalidateQueries({ queryKey: ['trips'] });
      navigate('/trips/' + encodeURIComponent(next.adoptedTripId));
    } else setSession(next);
  }
  const submit = useMutation({
    mutationFn: async (value: string) => {
      if (session?.draft) {
        const adopted = await api.adopt(session.id, session.draftVersion, value);
        if (!adopted.tripId) throw new ApiError(400);
        return { ...adopted.session, adoptedTripId: adopted.tripId };
      }
      const question = session?.question;
      if (session && question && question.id !== 'confirm') {
        return api.answer(session.id, session.version, question.id, value);
      }
      const input = JSON.stringify([locale, session?.id, session?.version, prompt]);
      if (input !== key.current?.input) key.current = { input, id: crypto.randomUUID() };
      if (!session) return api.createPlan(prompt.trim(), key.current.id);
      const job = await api.generate(session.id, session.version, key.current.id);
      return pending(job) ? { ...session, job } : finishJob(job);
    },
    onSuccess: acceptSession,
  });
  const refresh = useMutation({
    mutationFn: (id: string) => api.plan(id),
    onSuccess: next => { acceptSession(next); submit.reset(); },
  });
  const error = refresh.error ?? submit.error;
  const status = error instanceof ApiError ? error.status : undefined;
  const invalid = session?.question?.id === 'destination' ? 'planInvalidCity'
    : session?.question?.id === 'constraints' ? 'planInvalidBooking' : 'planInvalid';
  const message = status === 400 ? invalid : status === 409 ? 'planConflict' : status === 429 ? 'planLimited' : 'unavailable';
  return {
    session, active, send: submit.mutate, busy: submit.isPending || refresh.isPending || !!active,
    reset() { setSession(undefined); submit.reset(); refresh.reset(); key.current = undefined; },
    errorMessage: poll.isError ? 'unavailable' : error ? message : undefined,
    retry: poll.isError ? () => void poll.refetch()
      : submit.error instanceof ApiError && submit.error.status === 409 && session ? () => refresh.mutate(session.id) : undefined,
  };
}

interface StepProps {
  profile: PlanningProfile;
  send: (value: string) => void;
  busy: boolean;
}

function Bookings({ profile, send, busy }: StepProps) {
  const { t } = useLocale();
  const [ids, setIds] = useState([1]);
  return <form className="plan-bookings" onSubmit={event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const anchors = ids.map(id => ({
      city: profile.destination, dayIndex: Number(values.get('day' + id)), kind: values.get('kind' + id),
      title: values.get('title' + id), location: values.get('location' + id),
      start: values.get('start' + id), end: values.get('end' + id), bufferMinutes: Number(values.get('buffer' + id)),
    }));
    send(JSON.stringify(anchors));
  }}>
    {ids.map((id, index) => <fieldset className="plan-booking" key={id} disabled={busy}>
      <legend>{t('planBooking')} {index + 1}</legend>
      <div className="plan-booking-grid">
        <label>{t('planDay')}<span className="plan-select">
          <select name={'day' + id}>
            {Array.from({ length: profile.days ?? 1 }, (_, i) => <option key={i} value={i + 1}>{t('day', { n: i + 1 })}</option>)}
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </span></label>
        <label>{t('planKind')}<span className="plan-select">
          <select name={'kind' + id}>
            <option value="activity">{t('planActivity')}</option>
            <option value="arrival">{t('planArrival')}</option>
            <option value="departure">{t('planDeparture')}</option>
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </span></label>
        <label>{t('planBooking')}<input required name={'title' + id} maxLength={60} /></label>
        <label>{t('stop')}<input required name={'location' + id} maxLength={120} /></label>
        <label>{t('startTime')}<input required type="time" name={'start' + id} /></label>
        <label>{t('endTime')}<input required type="time" name={'end' + id} /></label>
        <label>{t('planBuffer')}<input required type="number" name={'buffer' + id} min={30} max={120} defaultValue={30} /></label>
      </div>
      {ids.length > 1 && <button type="button" onClick={() => setIds(ids.filter(other => other !== id))}>
        <X size={16} />{t('planRemoveBooking')}
      </button>}
    </fieldset>)}
    <div className="row">
      {ids.length < 3 && <button type="button" className="text-button" disabled={busy}
        onClick={() => setIds([...ids, Math.max(...ids) + 1])}><Plus size={16} />{t('planAddBooking')}</button>}
      <button className="action" disabled={busy}>{t('next')}<ArrowRight size={17} /></button>
    </div>
  </form>;
}

function FollowUp({ question, profile, send, busy }: StepProps & { question: PlanningQuestion }) {
  const { t } = useLocale();
  const [fixed, setFixed] = useState(false);
  function optionLabel(value: string) {
    switch (question.id) {
      case 'destination': return cityKeys.has(value) ? t(cityKeys.get(value)!) : value;
      case 'duration': return t('planDays', { count: Number(value) });
      case 'constraints': return t(value === 'fixed' ? 'planFixed' : 'flexible');
      default: return t(value);
    }
  }
  return <>
    <h2 aria-live="polite">{t(question.id)}</h2>
    {question.id === 'dates' && <p>{t('planDateLater')}</p>}
    <div className="plan-choices">
      {question.options.map(({ value }) => <button key={value} disabled={busy}
        aria-pressed={value === 'fixed' ? fixed : undefined}
        onClick={() => value === 'fixed' ? setFixed(!fixed) : send(value)}>
        {value === 'fixed' && <LockKeyhole size={16} />}{optionLabel(value)}
      </button>)}
    </div>
    {fixed && <Bookings profile={profile} send={send} busy={busy} />}
    {(question.id === 'dates' || question.id === 'destination') && <form className="plan-field" onSubmit={event => {
      event.preventDefault();
      send(String(new FormData(event.currentTarget).get('answer')).trim());
    }}>
      <label>{t(question.id === 'dates' ? 'date' : 'planCity')}
        <input required name="answer" disabled={busy} type={question.id === 'dates' ? 'date' : 'text'} />
      </label>
      <button className="action" disabled={busy}>{t('next')}<ArrowRight size={17} /></button>
    </form>}
  </>;
}

function Draft({ draft, profile, send, busy }: StepProps & { draft: PlanDraft }) {
  const { t } = useLocale();
  const [initialDate] = useState(() => profile.startDate ?? dayKey(new Date(Date.now() + 86_400_000).toISOString(), draft.timeZone));
  const [date, setDate] = useState(initialDate);
  const tentative = !profile.startDate && date === initialDate;
  const basic = draft.quality === 'basic' || draft.planningMethod === 'fallback';
  const city = cityKeys.get(draft.destination);
  return <>
    <h2>{city ? t(city) : draft.destination} · {t('planDays', { count: draft.days })}</h2>
    {basic ? <p className="plan-fallback">{t('planBasic')}</p> : draft.rationale && <p>{draft.rationale}</p>}
    {Array.from({ length: draft.days }, (_, i) => <section key={i} className="plan-draft">
      <h3>{t('day', { n: i + 1 })}</h3>
      <ol>{draft.items.filter(item => item.dayIndex === i + 1).map(item => {
        const label = item.id.startsWith('buffer-') ? 'planTransfer' : !item.place && !item.locked && fallbackLabels.get(item.title);
        return <li key={item.id} data-kind={item.type}>
          <time>{item.start}–{item.end}</time>
          <div>{label ? t(label) : item.title}
            {item.locked && <span className="plan-fixed"><LockKeyhole size={14} />{t('fixed')}</span>}
          </div>
        </li>;
      })}</ol>
    </section>)}
    <p className="plan-note">{t('planCheck')}</p>
    {tentative && <p id="plan-tentative-date" className="plan-tentative">{t('planTentativeDate')}</p>}
    <form className="plan-field" onSubmit={event => {
      event.preventDefault();
      send(date);
    }}>
      <label>{t('date')}<input type="date" name="date" required value={date} disabled={busy}
        aria-describedby={tentative ? 'plan-tentative-date' : undefined} onChange={event => setDate(event.target.value)} /></label>
      <button className="action" disabled={busy}><Check size={17} />{t('create')}</button>
    </form>
  </>;
}

export function PlanPage() {
  const { t } = useLocale();
  const [prompt, setPrompt] = useState('');
  const { session, busy, send, active, reset, errorMessage, retry } = usePlanner(prompt);
  const profile = session?.profile;
  const city = profile?.destination && cityKeys.get(profile.destination);
  const question = session?.question;
  return <div className="entry-page planner">
    <h1>{t('plan')}</h1>
    <p>{t('planLead')}</p>
    <div className="entry-layout">
      <section className="entry-panel surface" aria-busy={busy && !errorMessage}>
        {!session ? <form className="plan-start" onSubmit={event => { event.preventDefault(); send(''); }}>
          <label className="plan-idea" htmlFor="plan-prompt"><Feather size={20} />{t('planIdea')}
            <span aria-hidden="true">{prompt.length} / 1200</span>
          </label>
          <textarea id="plan-prompt" required maxLength={1200} disabled={busy} value={prompt}
            placeholder={t('prompt')} onChange={event => setPrompt(event.target.value)} />
          <button className="action" disabled={busy || !prompt.trim()}>{t('next')}<ArrowRight size={17} /></button>
        </form> : active ? null : session.draft ? (
          <Draft key={session.draftVersion} draft={session.draft} profile={session.profile} send={send} busy={busy} />
        ) : question && question.id !== 'confirm' ? (
          <FollowUp key={question.id} question={question} profile={session.profile} send={send} busy={busy} />
        ) : <>
          <h2><CalendarDays size={20} />{t('planReady')}</h2>
          <p>{t('planReview')}</p>
          {session.job?.kind === 'generate' && <p role="alert">{t('planRetry')}</p>}
          <button className="action" disabled={busy} onClick={() => send('')}>{t('generate')}<ArrowRight size={17} /></button>
        </>}
        {busy && !errorMessage && <p role="status">{t(active?.kind === 'generate' ? 'planGenerating' : active ? 'planReading' : 'busy')}</p>}
        {errorMessage && <p role="alert">{t(errorMessage)}</p>}
        {retry && <button className="text-button" onClick={retry}>{t('refresh')}</button>}
      </section>
      {profile ? <aside className="entry-aside plan-summary">
        <h2><Feather size={18} />{t('planIdea')}</h2>
        <p>{prompt}</p>
        <ul>
          {profile.destination && <li>{city ? t(city) : profile.destination}</li>}
          {profile.days && <li>{t('planDays', { count: profile.days })}</li>}
          {profile.datesDecided && <li>{profile.startDate ?? t('undecided')}</li>}
          {profile.mood && <li>{t(profile.mood)}</li>}
          {profile.anchors?.map(anchor => <li key={anchor.dayIndex + anchor.start}>{t('day', { n: anchor.dayIndex })} · {anchor.start} {anchor.title}</li>)}
        </ul>
        <button className="text-button" disabled={busy && !errorMessage} onClick={reset}>{t('edit')}</button>
      </aside> : <aside className="entry-aside">
        <h2>{t('planExamples')}</h2>
        {examples.map(([key, image]) => <button className="entry-example" key={key} disabled={busy} onClick={() => setPrompt(t(key))}>
          <img src={image} alt="" width="52" height="52" /><span>{t(key)}</span><ArrowUpLeft size={17} />
        </button>)}
      </aside>}
    </div>
  </div>;
}
