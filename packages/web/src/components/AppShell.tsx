import { Link, Outlet, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Suspense, useEffect } from 'react';
import { Download, Luggage, RefreshCw, WifiOff, X } from 'lucide-react';
import { useLocale } from '../i18n';
import { locales } from '../i18n/locale';
import { myTrips } from '../lib/travel';
import { installApp, updateApp, useShell } from '../lib/pwa';
import { UndoToast } from './UndoToast';

export function useTrips() {
  const online = useShell(state => state.online);
  const { pathname } = useLocation();
  return useQuery({
    queryKey: ['trips', online], queryFn: myTrips,
    enabled: !pathname.startsWith('/s/') && pathname !== '/status',
  });
}

function Banners() {
  const { pathname } = useLocation();
  const { online, diagnosed, dismissed, install, updateReady, undo } = useShell();
  const { t } = useLocale();
  const prompt = install && diagnosed && !dismissed;
  return <>
    {!online && !pathname.endsWith('/today') && <div role="status" className="notice"><WifiOff size={18} />{t('offline')}</div>}
    {undo && <UndoToast key={undo.optId} change={undo} />}
    {!undo && (updateReady || prompt) && <aside className="banner" role="status">
      {updateReady ? <RefreshCw size={18} /> : <Download size={18} />}
      <span>{t(updateReady ? 'update' : 'installHint')}</span>
      <button className="action" onClick={() => updateReady ? void updateApp(true) : void installApp()}>
        {t(updateReady ? 'refresh' : 'install')}
      </button>
      <button aria-label={t('close')} onClick={() => useShell.setState(updateReady ? { updateReady: false } : { dismissed: true })}><X size={18} /></button>
    </aside>}
  </>;
}

export function AppShell() {
  const { locale, setLocale, t } = useLocale();
  const { pathname } = useLocation();
  const trips = useTrips();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const brand = t('brand');
  const [name, subtitle] = brand.split(' · ');
  useEffect(() => { document.title = brand; }, [brand]);
  return <>
    <header className="masthead">
      <Link className="brand" to="/" aria-label={brand}>
        <img src="/compass.svg" alt="" width="33" height="33" />{name}{subtitle && <span><i> · </i>{subtitle}</span>}
      </Link>
      <nav className="flex items-center">
        <Link className="my-trips" to="/trips" aria-label={t('trips') + (trips.data ? ' (' + trips.data.length + ')' : '')}>
          <Luggage size={18} /><span>{t('trips')}</span>{trips.data && ' (' + trips.data.length + ')'}
        </Link>
        <div className="languages" role="group" aria-label={t('language')}>
          {locales.map((tag, i) => <button key={tag} lang={tag} aria-label={['简', '繁', 'EN'][i]} aria-pressed={locale === tag}
            onClick={() => setLocale(tag)}>{['简', '繁', 'EN'][i]}</button>)}
        </div>
      </nav>
    </header>
    <Banners />
    <main><Suspense fallback={<p role="status">{t('busy')}</p>}><Outlet /></Suspense></main>
    <footer><Link to="/status">{t('status')}</Link></footer>
  </>;
}
