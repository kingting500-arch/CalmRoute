import type { ReactElement } from 'react';
import { render, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../i18n';

afterEach(cleanup);

function Destination() {
  return <output>{useLocation().pathname}</output>;
}

export function renderPage(element: ReactElement, path = '/', route = path) {
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, networkMode: 'always', staleTime: 30_000 },
    mutations: { retry: false, networkMode: 'always' },
  } });
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={element} />
        <Route path="*" element={<Destination />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>);
}
