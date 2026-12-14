// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getRecordedDemo } from '../lib/demo-bundle';
import { renderPage } from '../test/renderPage';
import { AdjustBar } from './AdjustBar';

afterEach(() => { vi.unstubAllGlobals(); });

it('sends one proposal for rapid clicks and Enter, then unlocks a retry with the same key', async () => {
  const { optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
  const snapshot = { ...optimization.beforeSnapshot, tripId: 'sample' };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const requests = vi.fn<typeof fetch>(async url => {
    if (url === '/api/auth/guest') return Response.json({ user: { id: 'guest' } });
    await pending;
    return new Response(null, { status: 503 });
  });
  vi.stubGlobal('fetch', requests);
  const proposals = () => requests.mock.calls.filter(([url]) => url === '/api/trips/sample/adjustments/propose');
  renderPage(<AdjustBar snapshot={snapshot} date={snapshot.startDate} disabled={false} mobile={false} refresh={vi.fn()} />);
  const input = screen.getByTestId('adjust-input') as HTMLInputElement;
  const submit = screen.getByTestId('adjust-propose') as HTMLButtonElement;
  fireEvent.change(input, { target: { value: 'Start later' } });
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
    // jsdom does not synthesize the implicit form submission for Enter.
    fireEvent.submit(input.form!);
  });
  expect(submit.disabled).toBe(true);
  expect(input.disabled).toBe(true);
  await waitFor(() => expect(proposals()).toHaveLength(1));
  fireEvent.submit(input.form!);
  release();
  await screen.findByRole('alert');
  expect(proposals()).toHaveLength(1);
  expect(submit.disabled).toBe(false);
  fireEvent.submit(input.form!);
  await screen.findByRole('alert');
  expect(proposals()).toHaveLength(2);
  const [[, first], [, retry]] = proposals();
  expect(first?.method).toBe('POST');
  expect(JSON.parse(String(first?.body))).toMatchObject({ idempotencyKey: expect.any(String), text: 'Start later' });
  expect(retry?.body).toBe(first?.body);
});
