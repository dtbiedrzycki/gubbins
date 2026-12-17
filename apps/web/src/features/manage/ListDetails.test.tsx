import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ListDetails } from './ListDetails';

describe('ListDetails', () => {
  it('shows the title, description and guest link', () => {
    render(
      <ListDetails slug="abc123" onUnauthorized={() => {}} view={{ title: 'Baby Shower', description: 'Ship to **Elm Row**', theme: 'storybook', key: 'maple-lantern-otter', payment: { venmoHandle: null, zelleHandle: null }, items: [] }} />,
    );

    expect(screen.getByRole('heading', { name: 'Baby Shower' })).toBeInTheDocument();
    expect(screen.getByText('Elm Row').tagName).toBe('STRONG');
    expect(screen.getByText(`${window.location.origin}/wishlists/abc123#key=maple-lantern-otter`)).toBeInTheDocument();
  });

  it('opens the edit form under the saved title, and Cancel puts focus back on Edit', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ListDetails slug="abc123" onUnauthorized={() => {}} view={{ title: 'Baby Shower', description: null, theme: 'storybook', key: 'maple-lantern-otter', payment: { venmoHandle: null, zelleHandle: null }, items: [] }} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('List title')).toHaveFocus();
    await user.type(screen.getByLabelText('List title'), ' 2026');
    expect(screen.getByRole('heading', { name: 'Baby Shower' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus();
  });

  it('puts focus back on Edit after a save', async () => {
    server.use(http.put('/api/lists/:slug', () => HttpResponse.json({ ok: true })));
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ListDetails slug="abc123" onUnauthorized={() => {}} view={{ title: 'Baby Shower', description: null, theme: 'storybook', key: 'maple-lantern-otter', payment: { venmoHandle: null, zelleHandle: null }, items: [] }} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus());
  });

  it("sends the list's payment handles back unchanged when the owner saves without editing", async () => {
    const bodies: unknown[] = [];
    server.use(http.put('/api/lists/:slug', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true });
    }));
    const payment = { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' };
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ListDetails slug="abc123" onUnauthorized={() => {}} view={{ title: 'Baby Shower', description: null, theme: 'storybook', key: 'maple-lantern-otter', payment, items: [] }} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(bodies).toEqual([expect.objectContaining(payment)]));
  });
});
