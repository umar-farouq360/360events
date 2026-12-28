import { useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { ActiveRoute, Navbar } from './components/Navbar';
import { MarketplaceView } from './components/MarketplaceView';
import { EventDetailCheckout } from './components/EventDetailCheckout';
import { CustomerPortal } from './components/CustomerPortal';
import { OrganizerStudio } from './components/OrganizerStudio';
import { GateScannerView } from './components/GateScannerView';
import { AdminConsole } from './components/AdminConsole';
import { AuthModal } from './components/AuthModal';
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

export default function App() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const route = routeOf(pathname);
  const go = (target: ActiveRoute): void => {
    navigate(PATHS[target]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register' | 'verify'>('login');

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
      />
    </div>
  );
}
