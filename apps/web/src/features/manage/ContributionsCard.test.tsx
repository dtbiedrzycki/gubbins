import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ContributionsResponse } from '@gubbins/shared-types';
import { ContributionsCard } from './ContributionsCard';

const contributions = (over: Partial<ContributionsResponse['items'][number]>): ContributionsResponse['items'][number] =>
  ({ itemId: 'i1', purchases: [], holds: [], pledges: [], ...over });

describe('ContributionsCard', () => {
  // Dates in the current year show without one, so "now" is pinned.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-21T12:00:00.000Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('lists who bought a gift, on what day, with their message', () => {
    render(<ContributionsCard contributions={contributions({
      purchases: [{ name: 'Maya Chen', units: 1, message: 'Happy 30th!', purchasedAt: '2026-11-12T12:00:00.000Z' }],
    })} />);
    expect(screen.getByText('Bought')).toBeInTheDocument();
    expect(screen.getByText('Maya Chen')).toBeInTheDocument();
    expect(screen.getByText('Nov 12')).toBeInTheDocument();
    expect(screen.getByText('Happy 30th!')).toBeInTheDocument();
  });

  it('lists who holds a gift and until when, with the units when there are 2', () => {
    render(<ContributionsCard contributions={contributions({ holds: [{ name: 'Jo', units: 2, expiresAt: '2026-11-27T12:00:00.000Z' }] })} />);
    expect(screen.getByText('Held')).toBeInTheDocument();
    expect(screen.getByText('Jo · 2')).toBeInTheDocument();
    expect(screen.getByText('until Nov 27')).toBeInTheDocument();
  });

  const pledge = (payment: ContributionsResponse['items'][number]['pledges'][number]['payment']) =>
    contributions({ pledges: [{ name: 'Priya Nair', amountMinor: 6000, message: null, pledgedAt: '2026-11-03T12:00:00.000Z', payment }] });

  it.each([
    ['venmo', 'priya-n', 'Priya Nair · $60.00 · Venmo to @priya-n'],
    ['zelle', 'priya@example.com', 'Priya Nair · $60.00 · Zelle to priya@example.com'],
  ] as const)('lists who pledged to a group gift, with the amount and where they paid by %s', (method, handle, line) => {
    render(<ContributionsCard contributions={pledge({ method, handle, current: true })} />);
    expect(screen.getByText('Pledged')).toBeInTheDocument();
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("adds '(not your current handle)' to a pledge whose handle isn't the list's", () => {
    render(<ContributionsCard contributions={pledge({ method: 'venmo', handle: 'old-venmo', current: false })} />);
    expect(screen.getByText('Priya Nair · $60.00 · Venmo to @old-venmo (not your current handle)')).toBeInTheDocument();
  });

  it("adds 'payment method not recorded' to a pledge without one", () => {
    render(<ContributionsCard contributions={pledge(null)} />);
    expect(screen.getByText('Priya Nair · $60.00 · payment method not recorded')).toBeInTheDocument();
  });

  it('says no one has acted yet when every list is empty', () => {
    render(<ContributionsCard contributions={contributions({})} />);
    expect(screen.getByText('No one has held, bought or pledged yet.')).toBeInTheDocument();
  });

  it('shows a message as plain text, not markup', () => {
    const { container } = render(<ContributionsCard contributions={contributions({
      purchases: [{ name: 'Sam', units: 1, message: '<b>hi</b> *there*', purchasedAt: '2026-11-12T12:00:00.000Z' }],
    })} />);
    expect(screen.getByText('<b>hi</b> *there*')).toBeInTheDocument();
    expect(container.querySelector('b, em')).toBeNull();
  });
});
