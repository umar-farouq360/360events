import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { usePublicEvents } from '../api/events';
import { formatNaira, formatShortDate, type EventItem } from '@360events/shared';
import heroImage from '../assets/images/hero_lagos_concert_1796754484862.jpg';

interface MarketplaceViewProps {
  onSelectEvent: (eventId: string) => void;
  onGoOrganizer: () => void;
}

const CATEGORIES: Array<'All' | EventItem['category']> = [
  'All',
  'Music',
  'Tech & Design',
  'Arts & Culture',
  'Food & Drink',
  'Film & Lifestyle',
  'Community',
];

const CITIES: Array<'All' | EventItem['city']> = ['All', 'Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Online'];

export const MarketplaceView: React.FC<MarketplaceViewProps> = ({
  onSelectEvent,
  onGoOrganizer,
}) => {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | EventItem['category']>('All');
  const [city, setCity] = useState<'All' | EventItem['city']>('All');
  const [pricingFilter, setPricingFilter] = useState<'all' | 'free' | 'paid'>('all');
  const [policyModal, setPolicyModal] = useState<'privacy' | 'refund' | 'terms' | null>(null);

  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // The server applies search, category and city (and only ever returns public events); price is filtered here.
  const { data: eventsPage, isPending, isError, refetch } = usePublicEvents({
    pageSize: 100,
    ...(debouncedSearch === '' ? {} : { q: debouncedSearch }),
    ...(category === 'All' ? {} : { category }),
    ...(city === 'All' ? {} : { city }),
  });

  const discoverableEvents = useMemo(() => {
    return (eventsPage?.items ?? []).filter((ev) => {
      const minPrice = Math.min(...ev.tiers.map((t) => t.priceKobo));
      if (pricingFilter === 'free' && minPrice > 0) return false;
      if (pricingFilter === 'paid' && minPrice === 0 && ev.tiers.every((t) => t.priceKobo === 0)) {
        return false;
      }
      return true;
    });
  }, [eventsPage, pricingFilter]);

  const getStartingPriceLabel = (ev: EventItem) => {
    const prices = ev.tiers.map((t) => t.priceKobo);
    const min = Math.min(...prices);
    if (min === 0) return 'Free Entry';
    return `From ${formatNaira(min)}`;
  };

  return (
    <div className="space-y-16">
      {/* Section 1: Editorial Split Hero */}
      <section className="bg-[#121210] text-white border-b border-[#2A2824]">
        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-6 px-6 sm:px-10 py-12 lg:py-20 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              <p className="text-xs font-medium tracking-wide text-[#D6D0C6]">
                Lagos · Abuja · Port Harcourt · Ibadan
              </p>
              <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight leading-[1.08] text-white max-w-xl">
                Curated live culture, conferences, and gatherings across Nigeria.
              </h1>
              <p className="text-base text-[#C2BDB4] max-w-lg leading-relaxed">
                Every listing is reviewed before launch. Upfront Nigerian Naira pricing displays the ticket face value and platform fee before you reserve.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <a
                href="#events-catalog"
                className="px-6 py-3 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] text-white rounded-md transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                Browse Upcoming Events
                <ArrowRight className="w-4 h-4" />
              </a>
              <button
                type="button"
                onClick={onGoOrganizer}
                className="px-6 py-3 text-sm font-semibold border border-[#3E3B36] text-[#F7F5F2] hover:bg-[#1E1D1A] rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                Host an Event
              </button>
            </div>
          </div>

          <div className="lg:col-span-6 relative min-h-[280px] lg:min-h-[460px]">
            <img
              src={heroImage}
              alt="Live music and cultural showcase in Lagos"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover lg:absolute lg:inset-0"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#121210]/70 via-transparent to-transparent lg:bg-gradient-to-r lg:from-[#121210]/40 lg:to-transparent pointer-events-none" />
          </div>
        </div>
      </section>

      {/* Section 2: Featured Collection & Discovery Filters */}
      <section id="events-catalog" className="max-w-7xl mx-auto px-4 sm:px-8 space-y-8">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-6 border-b border-[#E6E2DC]">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#161513]">
              Upcoming Events
            </h2>
            <p className="text-sm text-[#5C5852] mt-1">
              Verified listings with atomic 10-minute checkout holds and signed QR credentials.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-[#5C5852] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search events or venues..."
                aria-label="Search events"
                className="pl-9 pr-3 py-2 text-sm bg-white border border-[#E6E2DC] rounded-md w-60"
              />
            </div>

            <select
              value={city}
              onChange={(e) => setCity(e.target.value as 'All' | EventItem['city'])}
              aria-label="Filter by city"
              className="px-3 py-2 text-sm bg-white border border-[#E6E2DC] rounded-md"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c === 'All' ? 'All Cities' : c}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 p-1 bg-[#EAE6DF] rounded-md">
              {(['all', 'free', 'paid'] as const).map((pf) => (
                <button
                  key={pf}
                  type="button"
                  onClick={() => setPricingFilter(pf)}
                  className={`px-3 py-1 text-xs font-semibold rounded transition-colors capitalize cursor-pointer whitespace-nowrap ${
                    pricingFilter === pf
                      ? 'bg-white text-[#161513] shadow-xs'
                      : 'text-[#5C5852] hover:text-[#161513]'
                  }`}
                >
                  {pf}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Category Segmented Controls */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                category === cat
                  ? 'bg-[#121210] text-white border-[#121210]'
                  : 'bg-white text-[#5C5852] border-[#E6E2DC] hover:text-[#161513]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* 3-Column Event Grid */}
        {isPending ? (
          <p role="status" className="py-12 text-center text-sm text-[#5C5852]">Loading events…</p>
        ) : isError ? (
          <div role="alert" className="bg-white border border-[#E6E2DC] rounded-lg p-12 text-center space-y-3">
            <p className="font-display text-lg font-semibold text-[#161513]">Events could not be loaded</p>
            <button type="button" onClick={() => void refetch()} className="text-sm font-semibold text-[#B45309] underline cursor-pointer">
              Try again
            </button>
          </div>
        ) : discoverableEvents.length === 0 ? (
          <div className="bg-white border border-[#E6E2DC] rounded-lg p-12 text-center space-y-3">
            <p className="font-display text-lg font-semibold text-[#161513]">
              No matching published events
            </p>
            <p className="text-sm text-[#5C5852]">
              Adjust your search terms or category filters to explore other listings across Nigeria.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCategory('All');
                setCity('All');
                setPricingFilter('all');
              }}
              className="px-4 py-2 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {discoverableEvents.map((ev) => {
              const totalRemaining = ev.tiers.reduce(
                (sum, t) => sum + Math.max(0, t.capacity - t.soldCount - t.reservedCount),
                0
              );
              return (
                <article
                  key={ev.id}
                  onClick={() => onSelectEvent(ev.id)}
                  className="group bg-white border border-[#E6E2DC] rounded-lg overflow-hidden cursor-pointer transition-transform duration-200 hover:-translate-y-0.5 flex flex-col"
                >
                  <div className="aspect-4/3 bg-[#1E1D1A] overflow-hidden relative">
                    {ev.coverImage ? (
                      <img
                        src={ev.coverImage}
                        alt={ev.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-[#121210] via-[#27241F] to-[#4A3219] p-6 flex flex-col justify-between text-white">
                        <span className="text-xs font-mono text-[#D6D0C6]">{ev.category}</span>
                        <span className="font-display text-2xl font-bold leading-tight">{ev.title}</span>
                      </div>
                    )}
                  </div>

                  <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-xs text-[#5C5852] truncate">
                        <span>{ev.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ev.city}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatShortDate(ev.startAt)}</span>
                      </div>
                      <h3 className="font-display text-lg font-bold text-[#161513] group-hover:text-[#B45309] transition-colors">
                        {ev.title}
                      </h3>
                      <p className="text-xs text-[#5C5852] truncate">{ev.venue}</p>
                    </div>

                    <div className="pt-3 border-t border-[#E6E2DC] flex items-center justify-between gap-3">
                      <span className="font-mono text-sm font-semibold tabular-nums text-[#161513]">
                        {getStartingPriceLabel(ev)}
                      </span>
                      <span
                        className={`text-xs font-medium tabular-nums ${
                          ev.status === 'suspended'
                            ? 'text-[#B91C1C]'
                            : ev.rescheduledAt
                              ? 'text-[#B45309]'
                              : totalRemaining === 0
                                ? 'text-[#B91C1C]'
                                : 'text-[#5C5852]'
                        }`}
                      >
                        {ev.status === 'suspended'
                          ? 'Sales Paused'
                          : ev.rescheduledAt
                            ? 'Rescheduled'
                            : totalRemaining === 0
                              ? 'Sold Out'
                              : `${totalRemaining} left`}
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Transparent Operations & Organizer Value Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-8">
        <div className="bg-white border border-[#E6E2DC] rounded-lg p-8 sm:p-10 grid grid-cols-1 md:grid-cols-3 gap-8">
          <div className="space-y-2">
            <p className="text-xs font-mono text-[#B45309]">01 · Upfront NGN Pricing</p>
            <h3 className="font-display text-lg font-bold text-[#161513]">Zero Hidden Charges</h3>
            <p className="text-sm text-[#5C5852] leading-relaxed">
              Ticket subtotal, configurable platform fee (5%), and total Naira payable are disclosed clearly before reservation. Free tickets incur ₦0 fee.
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-mono text-[#B45309]">02 · Pre-Event Organizer Liquidity</p>
            <h3 className="font-display text-lg font-bold text-[#161513]">Milestone NUBAN Payouts</h3>
            <p className="text-sm text-[#5C5852] leading-relaxed">
              Verified organizers receive up to 75% of net proceeds ahead of event day with a protected post-event reserve settled directly to Nigerian bank accounts.
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-mono text-[#B45309]">03 · NDPA &amp; FCCPA Aligned</p>
            <h3 className="font-display text-lg font-bold text-[#161513]">Auditable Consumer Rights</h3>
            <p className="text-sm text-[#5C5852] leading-relaxed">
              Cryptographically signed QR credentials protect entry without exposing personal data, paired with 7-day rescheduling refund remedies.
            </p>
          </div>
        </div>
      </section>

      {/* Section 4: Quiet Footer */}
      <footer className="border-t border-[#E6E2DC] bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#5C5852]">
          <div>
            <span className="font-display font-bold text-[#161513]">360Events</span>
            <span className="mx-2">·</span>
            <span>Nigerian Event Discovery &amp; Ticketing (NGN)</span>
          </div>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setPolicyModal('privacy')}
              className="hover:text-[#161513] cursor-pointer"
            >
              Privacy Notice (NDPA)
            </button>
            <button
              type="button"
              onClick={() => setPolicyModal('refund')}
              className="hover:text-[#161513] cursor-pointer"
            >
              Refund &amp; Cancellation Policy
            </button>
            <button
              type="button"
              onClick={() => setPolicyModal('terms')}
              className="hover:text-[#161513] cursor-pointer"
            >
              Terms of Service
            </button>
          </div>
        </div>
      </footer>

      {policyModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white border border-[#E6E2DC] rounded-lg max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E6E2DC] pb-3">
              <h3 className="font-display text-lg font-bold text-[#161513]">
                {policyModal === 'privacy' && 'Nigeria Data Protection Act (NDPA 2023) Notice'}
                {policyModal === 'refund' && 'Customer Refund & Cancellation Policy'}
                {policyModal === 'terms' && '360Events Terms of Service'}
              </h3>
              <button
                type="button"
                onClick={() => setPolicyModal(null)}
                className="p-1 text-[#5C5852] hover:text-[#161513] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-sm text-[#5C5852] space-y-3 leading-relaxed">
              {policyModal === 'privacy' && (
                <>
                  <p>
                    Customer registration collects only name, email address, and password (phone optional). QR tickets encode non-guessable signed credentials without customer PII.
                  </p>
                  <p>
                    You may request permanent account anonymization once you hold no valid upcoming tickets or open disputes. Statutory tax and financial ledger entries are preserved under an anonymous user reference for 6 years.
                  </p>
                </>
              )}
              {policyModal === 'refund' && (
                <>
                  <p>
                    Purchases are final by default. When an organizer cancels an event, customers receive a full refund of the ticket price; the platform fee is non-refundable under confirmed policy (subject to applicable Nigerian law).
                  </p>
                  <p>
                    For rescheduled events, ticket holders receive a 7-day window (or up to 48h prior to the new date) to claim a ticket-price refund. For technical faults or unfulfillable late payments, 360Events issues a 100% full refund including platform fee.
                  </p>
                </>
              )}
              {policyModal === 'terms' && (
                <>
                  <p>
                    360Events operates as Merchant of Record for NGN ticket purchases via licensed payment gateways. Organizers must complete identity and NUBAN verification and receive explicit administrative event approval prior to publication.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
