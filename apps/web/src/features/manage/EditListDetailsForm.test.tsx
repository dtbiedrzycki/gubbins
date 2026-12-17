import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mock } from '../../test/msw/mock';
import { server } from '../../test/msw/server';
import { EditListDetailsForm } from './EditListDetailsForm';

function renderForm(props: Partial<Parameters<typeof EditListDetailsForm>[0]> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <EditListDetailsForm slug="abc123" title="Baby Shower" description="Ship to Elm Row" theme="storybook" payment={{ venmoHandle: 'my-venmo', zelleHandle: null }} onDone={() => {}} onUnauthorized={() => {}} {...props} />
    </QueryClientProvider>,
  );
}

describe('EditListDetailsForm', () => {
  it('starts with the current details, sends the title trimmed, and sends null for a description cleared to blank', async () => {
    const bodies: unknown[] = [];
    server.use(http.put('/api/lists/:slug', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true });
    }));
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderForm({ onDone });

    expect(screen.getByLabelText('List title')).toHaveValue('Baby Shower');
    expect(screen.getByLabelText('List title')).toHaveAttribute('maxlength', '120');
    expect(screen.getByLabelText('About this list (optional)')).toHaveValue('Ship to Elm Row');
    expect(screen.getByLabelText('About this list (optional)')).toHaveAttribute('maxlength', '2000');

    await user.clear(screen.getByLabelText('List title'));
    await user.type(screen.getByLabelText('List title'), '  Shower  ');
    await user.clear(screen.getByLabelText('About this list (optional)'));
    await user.type(screen.getByLabelText('About this list (optional)'), '   ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bodies).toEqual([{ title: 'Shower', description: null, venmoHandle: 'my-venmo', zelleHandle: null, theme: 'storybook' }]);
  });

  it("starts with the list's payment handles", () => {
    renderForm({ payment: { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' } });

    expect(screen.getByLabelText('Venmo username')).toHaveValue('my-venmo');
    expect(screen.getByLabelText('Zelle email or US phone')).toHaveValue('me@example.com');
  });

  it.each([
    ['both payment handles trimmed', '  @new-venmo  ', '  new@example.com  ', { venmoHandle: '@new-venmo', zelleHandle: 'new@example.com' }],
    ['null for payment handles cleared to blank', '   ', '   ', { venmoHandle: null, zelleHandle: null }],
  ])('sends %s', async (_what, venmo, zelle, sent) => {
    const bodies: unknown[] = [];
    server.use(http.put('/api/lists/:slug', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true });
    }));
    const user = userEvent.setup();
    renderForm({ payment: { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' } });

    await user.clear(screen.getByLabelText('Venmo username'));
    await user.type(screen.getByLabelText('Venmo username'), venmo);
    await user.clear(screen.getByLabelText('Zelle email or US phone'));
    await user.type(screen.getByLabelText('Zelle email or US phone'), zelle);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(bodies).toEqual([expect.objectContaining(sent)]));
  });

  it('describes both handle fields with the group-gift hint', () => {
    renderForm();
    const hint = 'Group gifts need at least one handle.';
    expect(screen.getByLabelText('Venmo username')).toHaveAccessibleDescription(hint);
    expect(screen.getByLabelText('Zelle email or US phone')).toHaveAccessibleDescription(hint);
  });

  it("starts on the list's current style and sends the one the owner picks", async () => {
    const bodies: unknown[] = [];
    server.use(http.put('/api/lists/:slug', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true });
    }));
    const onDone = vi.fn();
    const user = userEvent.setup();
    renderForm({ theme: 'groovy', onDone });

    expect(screen.getByRole('radio', { name: 'Groovy' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Storybook' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bodies).toEqual([{ title: 'Baby Shower', description: 'Ship to Elm Row', venmoHandle: 'my-venmo', zelleHandle: null, theme: 'storybook' }]);
  });

  it('returns to the token gate when the save answers 404', async () => {
    server.use(mock('put', '/api/lists/{slug}', 404, { message: 'Not found' }));
    const onUnauthorized = vi.fn();
    const user = userEvent.setup();
    renderForm({ onUnauthorized });

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
  });

  it('says the list details could not be saved, and why, when the server fails', async () => {
    server.use(http.put('/api/lists/:slug', () => HttpResponse.json({ message: 'The list could not be saved.' }, { status: 500 })));
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the list details. Something went wrong on our end. Wait a moment, then try again.'));
  });
});
