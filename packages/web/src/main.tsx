import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import './i18n';
import './styles/base.css';
import { AppShell } from './components/AppShell';
import { Home } from './pages/Home';
import { ImportPage, PlanPage } from './pages/Entry';
import { TripPage, ComparisonPage, TripsPage, SharePage, StatusPage } from './pages/Trips';
import { Missing } from './components/Itinerary';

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
              <Route index element={<Home />} />
              <Route path="import" element={<ImportPage />} />
              <Route path="plan" element={<PlanPage />} />
              <Route path="trips" element={<TripsPage />} />
              <Route path="trips/:id" element={<TripPage />} />
              <Route path="trips/:id/optimize/:optId" element={<ComparisonPage />} />
              <Route path="trips/:id/today" element={<TripPage today />} />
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
