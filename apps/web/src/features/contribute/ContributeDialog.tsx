import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ListViewResponse, PledgeRequest } from '@gubbins/shared-types';
import { api, isNetworkFailure } from '../../api/client';
import { listViewKey } from '../holds/useListView';
import { formatMoney } from '../../lib/formatMoney';
import { parseUsd } from '../../lib/parseUsd';
import { venmoPayLink } from './paymentLinks';
import { readPreferredPayMethod, writePreferredPayMethod, type PayMethod } from './preferredPayMethod';
import { LimitedInput, LimitedTextarea } from '../../lib/LimitedField';
import { readGifterNames, writeGifterNames } from '../../lib/gifterNames';
import { actionErrorMessage } from '../../lib/actionErrorMessage';
import { useModalDialog } from '../../lib/useModalDialog';
import { clearDraft, saveDraft, type ContributeDraft } from './contributeDraft';

export interface ContributeDialogProps {
  slug: string;
  itemId: string;
  itemTitle: string;
  remainingMinor: number;
  payment: ListViewResponse['payment'];
  onPledged: (amountMinor: number) => void;
  onClose: () => void;
  /** A chip-in the guest left to pay: the dialog starts from it, on the pay step. */
  draft?: ContributeDraft;
}

/** The longest name and message the API takes. */
const NAME_MAX = 100;
const MESSAGE_MAX = 300;
const invalidAmount = 'Enter an amount like 25 or 25.50.';
const field = 'field mb-1';
const PAY_METHOD_LABEL: Record<PayMethod, string> = { venmo: 'Venmo', zelle: 'Zelle' };
type PaidTo = { method: PayMethod; handle: string };
/** Whether two handles reach the same account: Venmo usernames ignore case, as the API's `isCurrent` does, and Zelle handles arrive normalised. */
const sameHandle = (method: PayMethod, a: string, b: string) => (method === 'venmo' ? a.toLowerCase() === b.toLowerCase() : a === b);
/** A handle as the guest knows it: Venmo usernames with their @. */
const displayed = ({ method, handle }: PaidTo) => (method === 'venmo' ? `@${handle}` : handle);

/**
 * A real <dialog> (ADR-0024) in the HoldDialog style, mounted only while
 * open: opening it mints the pledge's idempotency key, so a retry on slow
 * wifi records one pledge. The first send locks the amount, name and message,
 * so a retry carries exactly what the key was first sent with; the server
 * would keep the first pledge anyway. It cannot be dismissed while the pledge
 * is in flight. On the pay step it keeps a draft, key included, so a guest
 * whose tab is dropped while paying can finish without pledging twice.
 */
export function ContributeDialog({ slug, itemId, itemTitle, remainingMinor, payment, onPledged, onClose, draft }: ContributeDialogProps) {
  const [idempotencyKey] = useState(() => draft?.idempotencyKey ?? crypto.randomUUID());
  const [step, setStep] = useState<'amount' | 'pay'>(draft ? 'pay' : 'amount');
  const [coverRest, setCoverRest] = useState(false);
  const [other, setOther] = useState('');
  const [amountText, setAmountText] = useState(draft?.amountText ?? '');
  const [name, setName] = useState(readGifterNames);
  const [message, setMessage] = useState(draft?.message ?? '');
  const [copied, setCopied] = useState('');
  const [chosenMethod, setChosenMethod] = useState<PayMethod | null>(readPreferredPayMethod);
  const queryClient = useQueryClient();
  const { mutate, isPending, isIdle, error } = useMutation({
    mutationFn: (input: PledgeRequest) => api.pledgeContribution(slug, itemId, input),
    // Settled, not success: a 409 also means the pledged total moved. Returning
    // the promise keeps the mutation pending until the fresh total lands, except
    // after a request that got no answer: that is reported at once, and the
    // refetch runs in the background.
    onSettled: (_, error) => {
      const refetched = queryClient.invalidateQueries({ queryKey: listViewKey(slug) });
      if (!(error && isNetworkFailure(error))) return refetched;
    },
  });

  const offered: PayMethod[] = [payment.venmoHandle && 'venmo', payment.zelleHandle && 'zelle'].filter((m): m is PayMethod => Boolean(m));
  const preferred = chosenMethod && offered.includes(chosenMethod) ? chosenMethod : offered.includes('venmo') ? 'venmo' : 'zelle';
  /** The list's handle for a method today, as the pair the dialog shows and sends. */
  const current = (m: PayMethod) => ({ method: m, handle: (m === 'venmo' ? payment.venmoHandle : payment.zelleHandle) ?? '' });
  // Frozen when the pay step opens, so a list refetch (on coming back from the Venmo app) can't swap the handle the guest paid.
  const [paidTo, setPaidTo] = useState(() => draft && (draft.payment ?? current(preferred)));
  const shown = paidTo ?? current(preferred);
  const method = shown.method;
  // The list's handle the guest last said they already paid despite, so only a later, different change asks again.
  const [answeredFor, setAnsweredFor] = useState<PaidTo | null>(null);
  const listHandle = current(method);
  const handleChanged = Boolean(paidTo) && !sameHandle(method, listHandle.handle, shown.handle)
    && !(answeredFor?.method === method && sameHandle(method, listHandle.handle, answeredFor.handle));
  // When the paid method went, the other one: a list with a group gift always offers one.
  const payInstead = listHandle.handle ? listHandle : current(offered[0]);

  useEffect(() => {
    if (step === 'pay' && paidTo) saveDraft(slug, { itemId, amountText, message, idempotencyKey, savedAt: Date.now(), payment: paidTo });
  }, [step, slug, itemId, amountText, message, idempotencyKey, paidTo]);

  function cancel() {
    // After a failed send the payment may be unrecorded, so the next visit offers the chip-in again, under the same key.
    // Before the pay step this dialog has saved nothing, so a stored draft is an earlier chip-in's.
    if (step === 'pay' && !sent) clearDraft(slug);
    onClose();
  }

  const { ref, onCancel, onClose: handleClose } = useModalDialog({ isPending, onClose: cancel });

  const sent = !isIdle;
  const lockedHint = sent && 'contribute-locked';
  const chosen = coverRest ? remainingMinor : parseUsd(other);
  const amount = parseUsd(amountText);
  // Names the method the guest may already have paid with even after the list dropped it.
  const waysToPay = (['venmo', 'zelle'] as const).filter((m) => offered.includes(m) || m === paidTo?.method).map((m) => PAY_METHOD_LABEL[m]).join(' or ');

  function alreadyPaid() {
    setAnsweredFor(listHandle);
    document.getElementById('contribute-name')?.focus(); // the answered notice's buttons are gone
  }

  function payInsteadChosen() {
    flushSync(() => setPaidTo(payInstead));
    // The answered notice's buttons are gone; with no valid amount there is no Venmo link, so the amount is next.
    (document.getElementById('contribute-pay-action') ?? document.getElementById('contribute-amount'))?.focus();
  }

  function send() {
    if (amount === null || isPending) return;
    const trimmedMessage = message.trim();
    mutate(
      { idempotencyKey, amountMinor: amount, name: name.trim(), ...(trimmedMessage && { message: trimmedMessage }), payment: shown },
      { onSuccess: (pledge) => { clearDraft(slug); onPledged(pledge.amountMinor); } },
    );
  }

  return (
    <dialog ref={ref} onClose={handleClose}
      onCancel={(event) => {
        writeGifterNames(name); // Escape can close the dialog without the name field ever losing focus
        onCancel(event);
      }}
      aria-labelledby="contribute-title" className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-[22px] bg-paper p-6 text-ink backdrop:bg-ink/50">
      <p id="contribute-title" className="mb-4 break-words font-display text-[1.3rem] leading-tight">Chip in toward &ldquo;{itemTitle}&rdquo;</p>
      {step === 'amount' ? (
        <>
          {remainingMinor > 0 && (
            <label className="mb-4 flex min-h-11 items-center gap-2">
              <input type="radio" checked={coverRest} onChange={() => { setCoverRest(true); setOther(''); }} className="size-5 accent-moss" />
              Cover the rest ({formatMoney(remainingMinor)})
            </label>
          )}
          <label className="mb-1 block" htmlFor="contribute-other">Another amount</label>
          <input id="contribute-other" inputMode="decimal" value={other} onChange={(e) => { setOther(e.target.value); setCoverRest(false); }}
            aria-invalid={Boolean(other.trim()) && chosen === null} aria-describedby="contribute-other-error" className={field} />
          <p id="contribute-other-error" className="mb-4 text-sm text-error">{other.trim() && chosen === null ? invalidAmount : ''}</p>
          <div className="flex gap-2">
            <button type="button" disabled={chosen === null} onClick={() => { setAmountText((chosen! / 100).toFixed(2)); setPaidTo(current(preferred)); setStep('pay'); }} className="btn-primary">Continue</button>
            <button type="button" onClick={cancel} className="btn-secondary">Cancel</button>
          </div>
        </>
      ) : (
        <>
          {draft && remainingMinor <= 0 && (
            <p className="mb-4">Others finished funding this gift while you were paying. If you already sent money, record it here.</p>
          )}
          <ol aria-label="How to chip in" className="mb-4 list-decimal pl-5 text-sm">
            <li>Check the amount, then send it with {waysToPay}.</li>
            <li>Once it has gone through, come back to this page.</li>
            <li>Add who the gift is from and choose &ldquo;I&apos;ve sent it&rdquo;, so the list shows the gift.</li>
          </ol>
          <label className="mb-1 block" htmlFor="contribute-amount">Amount (USD)</label>
          <input id="contribute-amount" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} disabled={isPending} readOnly={sent}
            aria-invalid={amount === null} aria-describedby={sent ? 'contribute-amount-error contribute-locked' : 'contribute-amount-error'} className={field} />
          <p id="contribute-amount-error" className="mb-4 text-sm text-error">{amount === null ? invalidAmount : ''}</p>
          {/* Held back with the pay link, and after "I already paid": switching methods and back would move the pledge to the list's new handle unasked. */}
          {offered.length > 1 && !handleChanged && !answeredFor && (
            <fieldset className="mb-4 grid grid-cols-2 rounded-[22px] border-[1.5px] border-ink bg-white p-1">
              <legend className="sr-only">Pay with</legend>
              {offered.map((option) => (
                <label key={option} className="relative grid min-h-11 cursor-pointer place-items-center rounded-[18px] has-checked:bg-ink has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue-500">
                  <input type="radio" name="pay-method" value={option} checked={method === option} className="absolute opacity-0"
                    onChange={() => { setChosenMethod(option); writePreferredPayMethod(option); setPaidTo(current(option)); setCopied(''); }} />
                  {PAY_METHOD_LABEL[option]}
                </label>
              ))}
            </fieldset>
          )}
          {/* Mounted empty, so a change during the pay step is announced; a resumed draft's notice reaches screen readers through the buttons' descriptions. */}
          <p id="contribute-handle-changed" aria-live="polite" className="mb-2 empty:mb-0">
            {handleChanged ? (listHandle.handle ? `The owner's ${PAY_METHOD_LABEL[method]} changed from ${displayed(shown)} to ${displayed(listHandle)} since you started.` : `The owner no longer takes ${PAY_METHOD_LABEL[method]} on this list.`) : ''}
          </p>
          {handleChanged && (
            <div className="mb-4 flex flex-wrap gap-2">
              <button type="button" onClick={alreadyPaid} aria-describedby="contribute-handle-changed" className="btn-secondary">I already paid {displayed(shown)}</button>
              <button type="button" onClick={payInsteadChosen} aria-describedby="contribute-handle-changed" className="btn-primary">{listHandle.handle ? `Pay ${displayed(listHandle)} instead` : `Pay with ${PAY_METHOD_LABEL[payInstead.method]} instead`}</button>
            </div>
          )}
          {/* Held back until the guest answers a change notice, so they can't pay the old handle twice. */}
          {method === 'venmo' && amount !== null && !handleChanged && (
            <div className="mb-4">
              <p className="mb-2"><a id="contribute-pay-action" href={venmoPayLink(shown.handle, amount, itemTitle)} target="_blank" rel="noopener noreferrer" className="btn-primary inline-flex items-center">Pay {formatMoney(amount)} with Venmo</a></p>
              <p className="text-sm text-muted">Opens Venmo with the payment information pre-filled.</p>
            </div>
          )}
          {method === 'zelle' && !handleChanged && (
            <div className="mb-4">
              <ol aria-label="Paying with Zelle" className="mb-2 list-decimal pl-5 text-sm">
                <li>Open your bank&rsquo;s app and choose <strong>Send money with Zelle</strong>.</li>
                <li>Send <strong>{amount === null ? 'the amount' : formatMoney(amount)}</strong> to the handle below.</li>
                <li>Add &ldquo;{itemTitle}&rdquo; as the memo.</li>
              </ol>
              <p className="flex flex-wrap items-center gap-2">
                <strong>{shown.handle}</strong>
                <button id="contribute-pay-action" type="button" onClick={() => navigator.clipboard.writeText(shown.handle).then(() => setCopied('Copied.'), () => setCopied("Couldn't copy. Select the handle instead."))} className="btn-secondary">Copy</button>
              </p>
            </div>
          )}
          <p role="status" aria-live="polite" className="mb-4 text-sm empty:mb-0">{copied}</p>
          <label className="mb-1 block" htmlFor="contribute-name">Gifter name(s)</label>
          <LimitedInput id="contribute-name" required value={name} onChange={(e) => setName(e.target.value)} onBlur={() => writeGifterNames(name)} max={NAME_MAX} disabled={isPending} readOnly={sent} describedBy={['contribute-name-hint', lockedHint]} className={`${field} mb-1`} />
          <p id="contribute-name-hint" className="mb-4 text-sm text-muted">Include everyone the gift is from, e.g. Sam &amp; Alex Smith.</p>
          <label className="mb-1 block" htmlFor="contribute-message">Message to the owner (optional)</label>
          <LimitedTextarea id="contribute-message" value={message} onChange={(e) => setMessage(e.target.value)} max={MESSAGE_MAX} disabled={isPending} readOnly={sent} describedBy={[lockedHint]} className="field mb-4" />
          {sent && <p id="contribute-locked" className="mb-4 text-sm text-muted">To change your details, cancel and start again.</p>}
          <p role="alert" className="mb-4 text-error empty:mb-0">{error && actionErrorMessage(error, "Couldn’t record your contribution.")}</p>
          <div className="flex gap-2">
            <button type="button" onClick={send} disabled={isPending || amount === null || !name.trim() || handleChanged} className="btn-primary">I&apos;ve sent it</button>
            <button type="button" onClick={cancel} disabled={isPending} className="btn-secondary">Cancel</button>
          </div>
        </>
      )}
    </dialog>
  );
}
