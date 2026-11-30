import type { ReactElement } from 'react';
import type { CreateListResponse } from '@gubbins/shared-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mock } from '../../test/msw/mock';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from '../../test/msw/server';
import { CreateListForm } from './CreateListForm';

function renderWithQueryClient(ui: ReactElement) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  server.use(mock('get', '/api/guest-key-suggestion', 200, { key: 'maple-lantern-otter' }));
});

async function fillAndSubmit(beforeSubmit: (user: ReturnType<typeof userEvent.setup>) => void | Promise<void> = () => {}) {
  const user = userEvent.setup();
  renderWithQueryClient(<CreateListForm />);
  await beforeSubmit(user);
  await screen.findByText('maple-lantern-otter');
  await user.type(screen.getByLabelText('List title'), 'Baby Shower');
  await user.type(screen.getByLabelText('Create secret'), 'the-secret');
  await user.click(screen.getByRole('button', { name: 'Create list' }));
}

describe('CreateListForm', () => {
  it('shows the guest link and owner token after a successful submit', async () => {
    server.use(mock('post', '/api/lists', 201, { slug: 'abc123', ownerToken: 'owner-secret-token', key: 'guest-key-value' }));
    await fillAndSubmit();

    expect(await screen.findByText('owner-secret-token')).toBeInTheDocument();
    expect(screen.getByTestId('guest-link')).toHaveAttribute('href', '/wishlists/abc123#key=guest-key-value');
  });

  it('never renders the owner token inside a link href (ADR-062)', async () => {
    server.use(mock('post', '/api/lists', 201, { slug: 'abc123', ownerToken: 'owner-secret-token', key: 'guest-key-value' }));
    await fillAndSubmit();
    await screen.findByText('owner-secret-token');

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toContain('owner-secret-token');
    }
  });

  it('shows the server error message when the request fails', async () => {
    server.use(mock('post', '/api/lists', 400, { message: 'Invalid request' }));
    // Screen readers miss a live region that arrives already holding its text.
    let alert: HTMLElement | undefined;
    await fillAndSubmit(() => {
      alert = screen.getByRole('alert');
      expect(alert).toBeEmptyDOMElement();
    });

    await waitFor(() => expect(alert).toHaveTextContent('Invalid request'));
    expect(screen.getByRole('alert')).toBe(alert);
  });

  it('sends the list title, the create secret and both payment handles, each trimmed', async () => {
    let body: unknown;
    server.use(http.post('/api/lists', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ slug: 'abc123', ownerToken: 'o', key: 'k' } satisfies CreateListResponse, { status: 201 });
    }));
    const user = userEvent.setup();
    renderWithQueryClient(<CreateListForm />);
    await screen.findByText('maple-lantern-otter');
    await user.type(screen.getByLabelText('List title'), ' Baby Shower ');
    await user.type(screen.getByLabelText('Create secret'), ' the-secret ');
    await user.type(screen.getByLabelText('Venmo username'), ' @my-venmo ');
    await user.type(screen.getByLabelText('Zelle email or US phone'), ' me@example.com ');
    await user.click(screen.getByRole('button', { name: 'Create list' }));
    await screen.findByTestId('guest-link');
    expect(body).toMatchObject({
      listTitle: 'Baby Shower', createSecret: 'the-secret', venmoHandle: '@my-venmo', zelleHandle: 'me@example.com',
    });
  });

  it('sends null for a payment handle left empty or only spaces', async () => {
    let body: unknown;
    server.use(http.post('/api/lists', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ slug: 'abc123', ownerToken: 'o', key: 'k' } satisfies CreateListResponse, { status: 201 });
    }));
    const user = userEvent.setup();
    renderWithQueryClient(<CreateListForm />);
    await screen.findByText('maple-lantern-otter');
    await user.type(screen.getByLabelText('List title'), 'Baby Shower');
    await user.type(screen.getByLabelText('Create secret'), 'the-secret');
    await user.type(screen.getByLabelText('Venmo username'), '  ');
    await user.click(screen.getByRole('button', { name: 'Create list' }));
    await screen.findByTestId('guest-link');
    expect(body).toMatchObject({ venmoHandle: null, zelleHandle: null });
  });

  it('limits the list title to 120 characters, the Venmo username to 31 and the Zelle handle to 254', () => {
    renderWithQueryClient(<CreateListForm />);
    expect(screen.getByLabelText('List title')).toHaveAttribute('maxlength', '120');
    expect(screen.getByLabelText('Venmo username')).toHaveAttribute('maxlength', '31');
    expect(screen.getByLabelText('Zelle email or US phone')).toHaveAttribute('maxlength', '254');
  });

  it('limits the list description to 2000 characters and explains where it shows', () => {
    renderWithQueryClient(<CreateListForm />);
    const field = screen.getByLabelText('About this list (optional)');
    expect(field).toHaveAttribute('maxlength', '2000');
    expect(field).toHaveAccessibleDescription('Guests see this above your list. If you want gifts mailed, add your shipping address here. Supports **bold**, *italics*, lists and links.');
  });

  it('sends the description trimmed, and leaves it out when blank', async () => {
    const bodies: Record<string, unknown>[] = [];
    server.use(http.post('/api/lists', async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ slug: 'abc123', ownerToken: 'o', key: 'k' } satisfies CreateListResponse, { status: 201 });
    }));
    await fillAndSubmit((user) => user.type(screen.getByLabelText('About this list (optional)'), '  12 Elm St  '));
    await screen.findByTestId('guest-link');
    cleanup();
    await fillAndSubmit((user) => user.type(screen.getByLabelText('About this list (optional)'), '   '));
    await screen.findByTestId('guest-link');
    expect(bodies[0]).toMatchObject({ listDescription: '12 Elm St' });
    expect(bodies[1]).not.toHaveProperty('listDescription');
  });

  it('explains that group gifts need a handle and handles are permanent', () => {
    renderWithQueryClient(<CreateListForm />);
    const hint = "Group gifts need at least one handle. Handles can't be changed later.";
    expect(screen.getByLabelText('Venmo username')).toHaveAccessibleDescription(hint);
    expect(screen.getByLabelText('Zelle email or US phone')).toHaveAccessibleDescription(hint);
  });

  it('links to the manage page in a new tab without the owner token, and warns that the token is private and shown only once', async () => {
    server.use(mock('post', '/api/lists', 201, { slug: 'abc123', ownerToken: 'owner-secret-token', key: 'guest-key-value' }));
    await fillAndSubmit();

    const link = await screen.findByRole('link', { name: 'Manage your list (opens in a new tab)' });
    expect(link).toHaveAttribute('href', '/wishlists/abc123/manage');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText("Keep this private. You need it to manage the list, and it isn't shown again.")).toBeInTheDocument();
  });

  it('moves focus to "Your list is ready" once the list is created', async () => {
    server.use(mock('post', '/api/lists', 201, { slug: 'abc123', ownerToken: 'o', key: 'k' }));
    await fillAndSubmit();

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Your list is ready' })).toHaveFocus());
  });

  it('sends the suggested key with the list', async () => {
    let body: unknown;
    server.use(http.post('/api/lists', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ slug: 'abc123', ownerToken: 'o', key: (body as { key: string }).key } satisfies CreateListResponse, { status: 201 });
    }));
    await fillAndSubmit();
    await screen.findByTestId('guest-link');
    expect(body).toMatchObject({ key: 'maple-lantern-otter' });
  });

  it('replaces the key when Regenerate is pressed, and sends the new one', async () => {
    const keys = ['maple-lantern-otter', 'cedar-pocket-wren'];
    server.use(http.get('/api/guest-key-suggestion', () => HttpResponse.json({ key: keys.shift() })));
    let body: unknown;
    server.use(http.post('/api/lists', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ slug: 'abc123', ownerToken: 'o', key: 'cedar-pocket-wren' } satisfies CreateListResponse, { status: 201 });
    }));
    const user = userEvent.setup();
    renderWithQueryClient(<CreateListForm />);
    await screen.findByText('maple-lantern-otter');
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByText('cedar-pocket-wren');
    await user.type(screen.getByLabelText('List title'), 'Baby Shower');
    await user.type(screen.getByLabelText('Create secret'), 'the-secret');
    await user.click(screen.getByRole('button', { name: 'Create list' }));
    await screen.findByTestId('guest-link');
    expect(body).toMatchObject({ key: 'cedar-pocket-wren' });
  });

  it('shows the error and keeps Create list disabled when the suggestion fails, then enables it once Regenerate retries', async () => {
    let calls = 0;
    server.use(http.get('/api/guest-key-suggestion', () => (
      ++calls === 1
        ? HttpResponse.json({ message: 'Suggestion unavailable' }, { status: 500 })
        : HttpResponse.json({ key: 'maple-lantern-otter' })
    )));
    const user = userEvent.setup();
    renderWithQueryClient(<CreateListForm />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Suggestion unavailable'));
    expect(screen.getByRole('button', { name: 'Create list' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByText('maple-lantern-otter');
    expect(screen.getByRole('button', { name: 'Create list' })).toBeEnabled();
  });
});
