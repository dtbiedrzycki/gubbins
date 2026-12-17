import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from '../../test/msw/server';
import { mock } from '../../test/msw/mock';
import { ContributeDialog, type ContributeDialogProps } from './ContributeDialog';
import { useListView } from '../holds/useListView';

/** Mounts the list view query, as the page does, so a pledge's refetch has something to refetch. */
function ListViewQuery() {
  return useListView('abc123').isSuccess ? <p>List loaded</p> : null;
}

function renderDialog(overrides: Partial<ContributeDialogProps> = {}, { withListView = false } = {}) {
  const props: ContributeDialogProps = {
    slug: 'abc123', itemId: 'item-1', itemTitle: 'Stand mixer', remainingMinor: 28750,
    payment: { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' },
    onPledged: vi.fn(), onClose: vi.fn(), ...overrides,
  };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const tree = (p: ContributeDialogProps) => <QueryClientProvider client={client}>{withListView && <ListViewQuery />}<ContributeDialog {...p} /></QueryClientProvider>;
  const result = render(tree(props));
  /** Re-renders with the list's new handles, as a list refetch would. */
  const setPayment = (payment: ContributeDialogProps['payment']) => result.rerender(tree({ ...props, payment }));
  return { props, setPayment, ...result };
}

/** Records every pledge request body; answers 201 after an optional delay. */
function pledgeEndpoint(wait = 0) {
  const bodies: Record<string, unknown>[] = [];
  server.use(http.post('/api/lists/abc123/items/item-1/contributions', async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    bodies.push(body);
    await delay(wait);
    return HttpResponse.json({ contributionId: 'c-1', itemId: 'item-1', amountMinor: body.amountMinor as number }, { status: 201 });
  }));
  return bodies;
}

async function continueWithTheRest(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText('Cover the rest ($287.50)'));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

async function chooseZelle(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('radio', { name: 'Zelle' }));
}

describe('ContributeDialog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers to cover the rest, and carries that amount into the payment step', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue('287.50');
  });

  it('offers no "cover the rest" when nothing remains', () => {
    renderDialog({ remainingMinor: 0 });
    expect(screen.queryByLabelText(/Cover the rest/)).not.toBeInTheDocument();
  });

  it('continues only with a valid amount, and says what one looks like', async () => {
    const user = userEvent.setup();
    renderDialog();
    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next).toBeDisabled();

    await user.type(screen.getByLabelText('Another amount'), '25.555');
    expect(next).toBeDisabled();
    expect(screen.getByText('Enter an amount like 25 or 25.50.')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Another amount'));
    await user.type(screen.getByLabelText('Another amount'), '$25.50');
    expect(next).toBeEnabled();
    await user.click(next);
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue('25.50');
  });

  it.each([
    ['Venmo', { venmoHandle: 'my-venmo', zelleHandle: null }],
    ['Zelle', { venmoHandle: null, zelleHandle: 'me@example.com' }],
    ['Venmo or Zelle', { venmoHandle: 'my-venmo', zelleHandle: 'me@example.com' }],
  ])('names %s as the way to pay in the first step', async (waysToPay, payment) => {
    const user = userEvent.setup();
    renderDialog({ payment });
    await continueWithTheRest(user);
    expect(within(screen.getByRole('list', { name: 'How to chip in' })).getAllByRole('listitem')[0]).toHaveTextContent(`Check the amount, then send it with ${waysToPay}.`);
  });

  it('lists the steps to pay and then record the gift', async () => {
    const user = userEvent.setup();
    renderDialog({ payment: { venmoHandle: null, zelleHandle: 'me@example.com' } });
    await continueWithTheRest(user);
    expect(within(screen.getByRole('list', { name: 'How to chip in' })).getAllByRole('listitem').map((step) => step.textContent)).toEqual([
      'Check the amount, then send it with Zelle.',
      'Once it has gone through, come back to this page.',
      'Add who the gift is from and choose \u201cI\'ve sent it\u201d, so the list shows the gift.',
    ]);
  });

  it("links to Venmo's payment link with the amount and the item as the note, in a new tab", async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    const link = screen.getByRole('link', { name: 'Pay $287.50 with Venmo' });
    expect(link).toHaveAttribute('href', 'https://venmo.com/my-venmo?txn=pay&amount=287.50&note=Stand%20mixer');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('offers no Venmo link without a Venmo handle', async () => {
    const user = userEvent.setup();
    renderDialog({ payment: { venmoHandle: null, zelleHandle: 'me@example.com' } });
    await continueWithTheRest(user);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('copies the Zelle handle and says so', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await chooseZelle(user);
    const announcement = screen.getByRole('status');
    expect(announcement).toBeEmptyDOMElement();

    expect(screen.getByText('me@example.com')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy' }));

    await expect(navigator.clipboard.readText()).resolves.toBe('me@example.com');
    expect(announcement).toHaveTextContent('Copied.');
  });

  it('clears the copy message when the guest switches method', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await chooseZelle(user);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('status')).toHaveTextContent('Copied.');

    await user.click(screen.getByRole('radio', { name: 'Venmo' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('starts on Venmo when the list offers both', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByRole('radio', { name: 'Venmo' })).toBeChecked();
    expect(screen.getByText('Opens Venmo with the payment information pre-filled.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it("shows only the chosen method's panel and remembers the choice for next time", async () => {
    const user = userEvent.setup();
    const first = renderDialog();
    await continueWithTheRest(user);
    await chooseZelle(user);
    expect(screen.queryByRole('link', { name: /with Venmo/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    const steps = screen.getByRole('list', { name: 'Paying with Zelle' });
    expect(steps).toHaveTextContent('Send $287.50 to the handle below.');
    expect(steps).toHaveTextContent('Add \u201cStand mixer\u201d as the memo.');

    first.unmount();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByRole('radio', { name: 'Zelle' })).toBeChecked();
  });

  it("falls back to the method the list offers when the remembered one isn't", async () => {
    localStorage.setItem('gubbins.payMethod', 'zelle');
    const user = userEvent.setup();
    renderDialog({ payment: { venmoHandle: 'my-venmo', zelleHandle: null } });
    await continueWithTheRest(user);
    expect(screen.getByRole('link', { name: /with Venmo/ })).toBeInTheDocument();
  });

  it('still works when the browser blocks storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByRole('radio', { name: 'Venmo' })).toBeChecked();
    await chooseZelle(user);
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('shows no switch when the list offers one method', async () => {
    const user = userEvent.setup();
    renderDialog({ payment: { venmoHandle: null, zelleHandle: 'me@example.com' } });
    await continueWithTheRest(user);
    expect(screen.queryByRole('group', { name: 'Pay with' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });

  it('needs the gifter names before the pledge can be sent', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByLabelText('Gifter name(s)')).toBeRequired();
    expect(screen.getByRole('button', { name: "I've sent it" })).toBeDisabled();
  });

  it('describes the gifter names field with a hint to include everyone the gift is from', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByLabelText('Gifter name(s)')).toHaveAccessibleDescription('Include everyone the gift is from, e.g. Sam & Alex Smith.');
  });

  it('limits the gifter names to 100 characters and the message to 300', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByLabelText('Gifter name(s)')).toHaveAttribute('maxlength', '100');
    expect(screen.getByLabelText('Message to the owner (optional)')).toHaveAttribute('maxlength', '300');
  });

  it('records the pledge with the trimmed details and reports the amount', async () => {
    const bodies = pledgeEndpoint();
    const user = userEvent.setup();
    const { props } = renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), ' Amara ');
    await user.type(screen.getByLabelText('Message to the owner (optional)'), ' Enjoy! ');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalledWith(28750));
    expect(bodies).toEqual([{ idempotencyKey: expect.any(String), amountMinor: 28750, name: 'Amara', message: 'Enjoy!', payment: { method: 'venmo', handle: 'my-venmo' } }]);
  });

  it('sends the Zelle handle once the guest switches to Zelle', async () => {
    const bodies = pledgeEndpoint();
    const user = userEvent.setup();
    const { props } = renderDialog();
    await continueWithTheRest(user);
    await chooseZelle(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({ payment: { method: 'zelle', handle: 'me@example.com' } });
  });

  describe('when the owner changes the handle while the guest pays', () => {
    const notice = "The owner's Venmo changed from @old-venmo to @new-venmo since you started.";

    /** Opens the pay step on Venmo's old-venmo, then refetches the list with `payment`. */
    async function payThenRefetch(user: ReturnType<typeof userEvent.setup>, payment: ContributeDialogProps['payment']) {
      const dialog = renderDialog({ payment: { venmoHandle: 'old-venmo', zelleHandle: 'me@example.com' } });
      await continueWithTheRest(user);
      dialog.setPayment(payment);
      return dialog;
    }

    async function sendAs(user: ReturnType<typeof userEvent.setup>, props: ContributeDialogProps) {
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      await user.click(screen.getByRole('button', { name: "I've sent it" }));
      await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalled());
    }

    it("says the owner's Venmo changed since the pay step opened", async () => {
      const user = userEvent.setup();
      const dialog = renderDialog({ payment: { venmoHandle: 'old-venmo', zelleHandle: 'me@example.com' } });
      await continueWithTheRest(user);
      const liveRegions = [...document.querySelectorAll('[aria-live]')];

      dialog.setPayment({ venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });

      // Filled into a live region already on the page, so screen readers announce it.
      expect(liveRegions).toContain(screen.getByText(notice));
    });

    it("says nothing when only the Venmo handle's capitals changed", async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'Old-Venmo', zelleHandle: 'me@example.com' });
      expect(screen.queryByRole('button', { name: /I already paid/ })).not.toBeInTheDocument();
    });

    it('sends the old handle once the guest says they already paid it', async () => {
      const bodies = pledgeEndpoint();
      const user = userEvent.setup();
      const { props } = await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.click(screen.getByRole('button', { name: 'I already paid @old-venmo' }));

      await sendAs(user, props);
      expect(bodies[0]).toMatchObject({ payment: { method: 'venmo', handle: 'old-venmo' } });
    });

    it('takes the notice away once the guest says they already paid', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.click(screen.getByRole('button', { name: 'I already paid @old-venmo' }));
      expect(screen.queryByText(notice)).not.toBeInTheDocument();
    });

    it('sends the new handle once the guest chooses to pay it', async () => {
      const bodies = pledgeEndpoint();
      const user = userEvent.setup();
      const { props } = await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.click(screen.getByRole('button', { name: 'Pay @new-venmo instead' }));

      expect(screen.getByRole('link', { name: /with Venmo/ })).toHaveAttribute('href', expect.stringContaining('new-venmo'));
      await sendAs(user, props);
      expect(bodies[0]).toMatchObject({ payment: { method: 'venmo', handle: 'new-venmo' } });
    });

    it('offers Zelle when the owner removed Venmo while the guest was paying', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: null, zelleHandle: 'me@example.com' });
      expect(screen.getByText('The owner no longer takes Venmo on this list.')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Pay with Zelle instead' }));
      expect(screen.getByText('me@example.com')).toBeInTheDocument();
    });

    it('still names Venmo in the first step after the owner removed it while the guest was paying', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: null, zelleHandle: 'me@example.com' });
      expect(within(screen.getByRole('list', { name: 'How to chip in' })).getAllByRole('listitem')[0]).toHaveTextContent('Check the amount, then send it with Venmo or Zelle.');
    });

    it('hides the pay link, and holds back "I\'ve sent it", until the guest answers the notice', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      expect(screen.queryByRole('link', { name: /with Venmo/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: "I've sent it" })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: 'I already paid @old-venmo' }));
      expect(screen.getByRole('link', { name: /with Venmo/ })).toHaveAttribute('href', expect.stringContaining('old-venmo'));
      expect(screen.getByRole('button', { name: "I've sent it" })).toBeEnabled();
    });

    it('holds back the "Pay with" choice until the guest answers the notice', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      expect(screen.queryByRole('group', { name: 'Pay with' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Pay @new-venmo instead' }));
      expect(screen.getByRole('group', { name: 'Pay with' })).toBeInTheDocument();
    });

    it('keeps the "Pay with" choice away after the guest says they already paid, so switching cannot move the pledge to the new handle', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.click(screen.getByRole('button', { name: 'I already paid @old-venmo' }));

      expect(screen.queryByRole('group', { name: 'Pay with' })).not.toBeInTheDocument();
    });

    it.each([
      ['I already paid @old-venmo', 'Gifter name(s)', { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' }],
      ['Pay @new-venmo instead', 'Pay $287.50 with Venmo', { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' }],
      ['Pay with Zelle instead', 'Copy', { venmoHandle: null, zelleHandle: 'me@example.com' }],
    ])('moves focus on from "%s" to %s', async (choice, next, payment) => {
      const user = userEvent.setup();
      await payThenRefetch(user, payment);
      await user.click(screen.getByRole('button', { name: choice }));
      expect(document.activeElement).toHaveAccessibleName(next);
    });

    it('moves focus to the amount from "Pay @new-venmo instead" while the amount is invalid', async () => {
      const user = userEvent.setup();
      await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.clear(screen.getByLabelText('Amount (USD)'));
      await user.click(screen.getByRole('button', { name: 'Pay @new-venmo instead' }));
      expect(screen.getByLabelText('Amount (USD)')).toHaveFocus();
    });

    it('says so again when the handle changes a second time after "I already paid"', async () => {
      const user = userEvent.setup();
      const { setPayment } = await payThenRefetch(user, { venmoHandle: 'new-venmo', zelleHandle: 'me@example.com' });
      await user.click(screen.getByRole('button', { name: 'I already paid @old-venmo' }));

      setPayment({ venmoHandle: 'third-venmo', zelleHandle: 'me@example.com' });
      expect(screen.getByText("The owner's Venmo changed from @old-venmo to @third-venmo since you started.")).toBeInTheDocument();
    });
  });

  it('remembers the names once the name field loses focus', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Sam & Alex');
    await user.tab();

    expect(localStorage.getItem('gubbins.gifterNames')).toBe('Sam & Alex');
  });

  it('remembers the names when the dialog is escaped', async () => {
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Sam & Alex');
    screen.getByRole('dialog', { hidden: true }).dispatchEvent(new Event('cancel', { cancelable: true }));

    expect(localStorage.getItem('gubbins.gifterNames')).toBe('Sam & Alex');
  });

  it('remembers the names when a button is pressed, even if the pledge then fails', async () => {
    server.use(mock('post', '/api/lists/{slug}/items/{itemId}/contributions', 409, { code: 'amount_out_of_range', message: 'Try a smaller amount.' }));
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Sam & Alex');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBeEmptyDOMElement());
    expect(localStorage.getItem('gubbins.gifterNames')).toBe('Sam & Alex');
  });

  it('starts with the gifter names last used on this device', async () => {
    localStorage.setItem('gubbins.gifterNames', 'Sam & Alex Smith');
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    expect(screen.getByLabelText('Gifter name(s)')).toHaveValue('Sam & Alex Smith');
  });

  it('sends one request for two fast taps', async () => {
    const bodies = pledgeEndpoint(50);
    const user = userEvent.setup();
    const { props } = renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
    const send = screen.getByRole('button', { name: "I've sent it" });
    await user.dblClick(send);

    await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalled());
    expect(bodies).toHaveLength(1);
  });

  it("shows the server's reason in the alert region, and keeps what was sent locked for a retry", async () => {
    const message = 'That amount is more than this gift can take. Try a smaller amount.';
    server.use(mock('post', '/api/lists/{slug}/items/{itemId}/contributions', 409, { code: 'amount_out_of_range', message }));
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    const alert = screen.getByRole('alert');
    expect(alert).toBeEmptyDOMElement();
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(alert).toHaveTextContent(message));
    for (const label of ['Amount (USD)', 'Gifter name(s)', 'Message to the owner (optional)']) {
      expect(screen.getByLabelText(label)).toHaveAttribute('readonly');
      expect(screen.getByLabelText(label)).toHaveAccessibleDescription(expect.stringContaining('To change your details, cancel and start again.'));
    }
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  describe('a chip-in left to pay', () => {
    const DRAFT_KEY = 'gubbins:contribute-draft:abc123';
    const draft = { itemId: 'item-1', amountText: '25.00', message: 'Enjoy!', idempotencyKey: 'saved-key', savedAt: Date.now(), payment: { method: 'venmo' as const, handle: 'my-venmo' } };
    const stored = () => JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as typeof draft | null;

    it('saves the amount, message and pledge key while on the pay step', async () => {
      const user = userEvent.setup();
      renderDialog();
      await continueWithTheRest(user);
      await user.type(screen.getByLabelText('Message to the owner (optional)'), 'Enjoy!');

      expect(stored()).toEqual({ itemId: 'item-1', amountText: '287.50', message: 'Enjoy!', idempotencyKey: expect.any(String), savedAt: expect.any(Number), payment: { method: 'venmo', handle: 'my-venmo' } });
    });

    it('sends the saved pledge key so a pledge already made is not doubled', async () => {
      const bodies = pledgeEndpoint();
      const user = userEvent.setup();
      const { props } = renderDialog({ draft });
      expect(screen.getByLabelText('Amount (USD)')).toHaveValue('25.00');
      expect(screen.getByLabelText('Message to the owner (optional)')).toHaveValue('Enjoy!');
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      await user.click(screen.getByRole('button', { name: "I've sent it" }));

      await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalledWith(2500));
      expect(bodies).toEqual([{ idempotencyKey: 'saved-key', amountMinor: 2500, name: 'Amara', message: 'Enjoy!', payment: { method: 'venmo', handle: 'my-venmo' } }]);
    });

    // The dialog reopens on the pay step; the owner changed the handle after the guest paid.
    const changedSince = { draft: { ...draft, payment: { method: 'venmo' as const, handle: 'paid-venmo' } }, payment: { venmoHandle: 'new-venmo', zelleHandle: null } };

    it('a resumed chip-in asks which handle the guest paid when the owner changed it since', () => {
      renderDialog(changedSince);
      // The notice mounts already filled, so the buttons carry it as their description.
      const notice = "The owner's Venmo changed from @paid-venmo to @new-venmo since you started.";
      expect(screen.getByRole('button', { name: 'I already paid @paid-venmo' })).toHaveAccessibleDescription(notice);
      expect(screen.getByRole('button', { name: 'Pay @new-venmo instead' })).toHaveAccessibleDescription(notice);
    });

    it("a resumed chip-in sends the handle the guest already paid, not the list's new one", async () => {
      const bodies = pledgeEndpoint();
      const user = userEvent.setup();
      const { props } = renderDialog(changedSince);
      await user.click(screen.getByRole('button', { name: 'I already paid @paid-venmo' }));
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      await user.click(screen.getByRole('button', { name: "I've sent it" }));

      await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalled());
      expect(bodies[0]).toMatchObject({ payment: { method: 'venmo', handle: 'paid-venmo' } });
    });

    it('holds back a resumed Zelle handle and Copy until the guest answers the change notice', async () => {
      const user = userEvent.setup();
      renderDialog({
        draft: { ...draft, payment: { method: 'zelle', handle: 'old@example.com' } },
        payment: { venmoHandle: null, zelleHandle: 'new@example.com' },
      });
      expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
      expect(screen.queryByText('old@example.com', { selector: 'strong' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'I already paid old@example.com' }));
      expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
      expect(screen.getByText('old@example.com', { selector: 'strong' })).toBeInTheDocument();
    });

    it("notes that others finished funding the gift when a resumed draft's gift is fully funded", () => {
      renderDialog({ draft, remainingMinor: 0 });
      expect(screen.getByText('Others finished funding this gift while you were paying. If you already sent money, record it here.')).toBeInTheDocument();
    });

    it('clears the draft on cancel', async () => {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      const user = userEvent.setup();
      const { props } = renderDialog({ draft });
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(props.onClose).toHaveBeenCalled();
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it.each([
      ['got no answer', () => HttpResponse.error()],
      ['was refused', () => HttpResponse.json({ code: 'amount_out_of_range', message: 'Try a smaller amount.' }, { status: 409 })],
    ])('keeps the draft when the guest cancels after "I\'ve sent it" %s', async (_outcome, answer) => {
      server.use(http.post('/api/lists/:slug/items/:itemId/contributions', answer));
      const user = userEvent.setup();
      const { props } = renderDialog({ draft });
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      await user.click(screen.getByRole('button', { name: "I've sent it" }));
      await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBeEmptyDOMElement());

      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(props.onClose).toHaveBeenCalled();
      expect(stored()).toMatchObject({ idempotencyKey: 'saved-key', payment: { method: 'venmo', handle: 'my-venmo' } });
    });

    it('keeps an earlier chip-in\'s draft when a new one is cancelled before the pay step', async () => {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      const user = userEvent.setup();
      renderDialog({ itemId: 'item-2' });
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(stored()).toEqual(draft);
    });

    it('clears the draft once the pledge is recorded', async () => {
      pledgeEndpoint();
      const user = userEvent.setup();
      const { props } = renderDialog({ draft });
      await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
      await user.click(screen.getByRole('button', { name: "I've sent it" }));

      await vi.waitFor(() => expect(props.onPledged).toHaveBeenCalled());
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
  });

  it('tells the guest a server failure was on our end, led by what could not be done', async () => {
    server.use(http.post('/api/lists/:slug/items/:itemId/contributions', () => HttpResponse.json({ message: 'boom' }, { status: 500 })));
    const user = userEvent.setup();
    renderDialog();
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Couldn’t record your contribution\. Something went wrong on our end\./));
  });

  it('reports a pledge that got no answer without waiting for the refetch', async () => {
    let gets = 0;
    server.use(
      // The list loads, then its refetch never answers. Any body will do: the dialog doesn't read it.
      http.get('/api/lists/abc123', () => (++gets === 1 ? HttpResponse.json({}) : new Promise<never>(() => {}))),
      http.post('/api/lists/:slug/items/:itemId/contributions', () => HttpResponse.error()),
    );
    const user = userEvent.setup();
    renderDialog({}, { withListView: true });
    await screen.findByText('List loaded');
    await continueWithTheRest(user);
    await user.type(screen.getByLabelText('Gifter name(s)'), 'Amara');
    await user.click(screen.getByRole('button', { name: "I've sent it" }));

    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Couldn’t record your contribution\. /));
    expect(gets).toBe(2);
  });
});
