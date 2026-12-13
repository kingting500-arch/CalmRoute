import { StrictMode, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import './i18n';
import './styles/base.css';
import { AppShell } from './components/AppShell';
import { LandingPage, TryDemoPage } from './pages/LandingPage';
import { TripsPage } from './pages/Trips';
import { Missing } from './components/Itinerary';

const ImportPage = lazy(() => import('./pages/ImportPage').then(m => ({ default: m.ImportPage })));
const PlanPage = lazy(() => import('./pages/PlanPage').then(m => ({ default: m.PlanPage })));
const OptimizeProofPage = lazy(() => import('./pages/OptimizeProofPage').then(m => ({ default: m.OptimizeProofPage })));
const TripWorkbenchPage = lazy(() => import('./pages/TripWorkbenchPage').then(m => ({ default: m.TripWorkbenchPage })));
const OnTripPage = lazy(() => import('./pages/OnTripPage').then(m => ({ default: m.OnTripPage })));
const SharePage = lazy(() => import('./pages/SharePage').then(m => ({ default: m.SharePage })));
const StatusPage = lazy(() => import('./pages/StatusPage').then(m => ({ default: m.StatusPage })));

const client = new QueryClient({
  defaultOptions: {
    // Let offline requests enter networkFirst instead of parking them until reconnect.
    queries: { networkMode: 'always', retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
    mutations: { networkMode: 'always', retry: false },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <MotionConfig reducedMotion="user">
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<LandingPage />} />
              <Route path="try/:slug" element={<TryDemoPage />} />
              <Route path="import" element={<ImportPage />} />
              <Route path="plan" element={<PlanPage />} />
              <Route path="trips" element={<TripsPage />} />
              <Route path="trips/:id" element={<TripWorkbenchPage />} />
              <Route path="trips/:id/optimize/:optId" element={<OptimizeProofPage />} />
              <Route path="trips/:id/today" element={<OnTripPage />} />
              <Route path="s/:token" element={<SharePage />} />
              <Route path="status" element={<StatusPage />} />
              <Route path="*" element={<Missing />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
);
