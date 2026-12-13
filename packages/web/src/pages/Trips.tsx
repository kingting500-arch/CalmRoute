import { Link } from 'react-router';
import { ArrowRight } from 'lucide-react';
import { useLocale } from '../i18n';
import { ApiError } from '../lib/api';
import { useTrips } from '../components/AppShell';
import { Missing } from '../components/Itinerary';

function Waiting({ error }: { error: Error | null }) {
  const { t } = useLocale();
  if (!error) return <p role="status">{t('loading')}</p>;
  return <Missing kind={error instanceof ApiError && error.status === 404 ? 'notFound' : 'unavailable'} />;
}

export function TripsPage() {
  const query = useTrips();
  const { t } = useLocale();
  if (!query.data) return <Waiting error={query.error} />;
  return <section className="sheet surface">
    <h1>{t('trips')} ({query.data.length})</h1>
    {!query.data.length && <Missing kind="empty" />}
    {query.data.map(trip => <Link key={trip.id} to={'/trips/' + trip.id} className="row trip-link">
      <div><h2>{trip.title}</h2><p>{trip.startDate} – {trip.endDate}</p></div><ArrowRight />
    </Link>)}
  </section>;
}
