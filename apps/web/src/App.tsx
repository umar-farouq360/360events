import { useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { Mail } from 'lucide-react';
import { PlatformProvider, usePlatform } from './services/platformStore';
import { ActiveRoute, Navbar } from './components/Navbar';
import { MarketplaceView } from './components/MarketplaceView';
import { EventDetailCheckout } from './components/EventDetailCheckout';
import { CustomerPortal } from './components/CustomerPortal';
import { OrganizerStudio } from './components/OrganizerStudio';
import { GateScannerView } from './components/GateScannerView';
import { AdminConsole } from './components/AdminConsole';
import { AuthModal } from './components/AuthModal';
import { OtpInboxDrawer } from './components/OtpInboxDrawer';
import { CheckoutCallback } from './components/CheckoutCallback';

const PATHS: Record<ActiveRoute, string> = {
  discover: '/',
  event: '/events',
  customer: '/tickets',
  organizer: '/organizer',
  scanner: '/scanner',
  admin: '/admin',
};

function routeOf(pathname: string): ActiveRoute {
  if (pathname.startsWith('/events')) return 'event';
  if (pathname.startsWith('/tickets') || pathname.startsWith('/checkout')) return 'customer';
  if (pathname.startsWith('/organizer')) return 'organizer';
  if (pathname.startsWith('/scanner')) return 'scanner';
  if (pathname.startsWith('/admin')) return 'admin';
  return 'discover';
}

function EventRoute({ onOpenAuth }: { onOpenAuth: (mode?: 'login' | 'register' | 'verify') => void }) {
  const { eventId } = useParams<{ eventId: string }>();
  const navigate = useNavigate();
  if (eventId === undefined) return <Navigate to="/" replace />;
  return (
    <EventDetailCheckout
      eventId={eventId}
      onBack={() => navigate('/')}
      onOpenAuth={onOpenAuth}
      onGoTickets={() => navigate('/tickets')}
    />
  );
}

function AppShell() {
  const { currentUser, unreadEmailCount, quickSwitchPersona } = usePlatform();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const route = routeOf(pathname);
  const go = (target: ActiveRoute): void => {
    navigate(PATHS[target]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register' | 'verify'>('login');
  const [inboxOpen, setInboxOpen] = useState(false);

  const openAuth = (mode: 'login' | 'register' | 'verify' = 'login') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F5F2] text-[#161513]">
      <Navbar
        activeRoute={route}
        onNavigate={go}
        onOpenAuth={() => openAuth('login')}
      />

      {/* Phase A Preview Workspace Bar (below header, outside 3-zone top bar) */}
      <div className="bg-[#EFECE6] border-b border-[#E6E2DC] px-4 sm:px-8 py-2">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#5C5852]">Preview Role Switch:</span>
            {[
              { id: 'usr-cust-1', label: 'Adaeze (Customer)' },
              { id: 'usr-cust-2', label: 'Chidi (Unverified OTP)' },
              { id: 'usr-org-1', label: 'Tunde (Organizer)' },
              { id: 'usr-admin-1', label: 'Umar (Admin · MFA)' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => quickSwitchPersona(p.id)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  currentUser?.id === p.id
                    ? 'bg-[#121210] text-white border-[#121210]'
                    : 'bg-white text-[#161513] border-[#E6E2DC] hover:bg-[#FAFAFA]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setInboxOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-[#E6E2DC] rounded text-[11px] font-semibold text-[#161513] hover:border-[#B45309] cursor-pointer whitespace-nowrap"
          >
            <Mail className="w-3.5 h-3.5 text-[#B45309]" />
            Verification &amp; Event Inbox ({unreadEmailCount} unread)
          </button>
        </div>
      </div>

      <main className="flex-1">
        <Routes>
          <Route
            path="/"
            element={
              <MarketplaceView
                onSelectEvent={(id) => {
                  navigate(`/events/${encodeURIComponent(id)}`);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onGoOrganizer={() => go('organizer')}
              />
            }
          />
          <Route path="/events/:eventId" element={<EventRoute onOpenAuth={openAuth} />} />
          <Route path="/checkout/callback" element={<CheckoutCallback onOpenAuth={() => openAuth('login')} />} />
          <Route
            path="/tickets"
            element={<CustomerPortal onOpenAuth={openAuth} onBrowseEvents={() => go('discover')} />}
          />
          <Route
            path="/organizer"
            element={<OrganizerStudio onOpenAuth={() => openAuth('login')} onGoScanner={() => go('scanner')} />}
          />
          <Route path="/scanner" element={<GateScannerView />} />
          <Route path="/admin" element={<AdminConsole onOpenAuth={() => openAuth('login')} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      <AuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onOpenInbox={() => setInboxOpen(true)}
      />

      <OtpInboxDrawer open={inboxOpen} onClose={() => setInboxOpen(false)} />
    </div>
  );
}

export default function App() {
  return (
    <PlatformProvider>
      <AppShell />
    </PlatformProvider>
  );
}
