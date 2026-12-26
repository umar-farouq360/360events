import React from 'react';
import { useCurrentUser, useLogout } from '../api/auth';

export type ActiveRoute = 'discover' | 'event' | 'customer' | 'organizer' | 'scanner' | 'admin';

interface NavbarProps {
  activeRoute: ActiveRoute;
  onNavigate: (route: ActiveRoute) => void;
  onOpenAuth: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ activeRoute, onNavigate, onOpenAuth }) => {
  const currentUser = useCurrentUser().data ?? null;
  const logoutMutation = useLogout();

  const navLinkClass = (isActive: boolean) =>
    `text-sm font-medium transition-colors whitespace-nowrap shrink-0 pb-0.5 border-b-2 ${
      isActive
        ? 'text-[#161513] border-[#B45309]'
        : 'text-[#5C5852] border-transparent hover:text-[#161513] hover:border-[#E6E2DC]'
    }`;

  return (
    <header className="sticky top-0 z-30 bg-[#F7F5F2]/95 backdrop-blur-sm border-b border-[#E6E2DC]">
      <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => onNavigate('discover')}
          className="font-display text-xl font-bold tracking-tight text-[#161513] whitespace-nowrap shrink-0 cursor-pointer"
        >
          360Events
        </button>

        <nav className="hidden md:flex items-center gap-7" aria-label="Primary Navigation">
          <button
            type="button"
            onClick={() => onNavigate('discover')}
            className={navLinkClass(activeRoute === 'discover' || activeRoute === 'event')}
          >
            Discover
          </button>
          <button
            type="button"
            onClick={() => onNavigate('customer')}
            className={navLinkClass(activeRoute === 'customer')}
          >
            My Tickets
          </button>
          <button
            type="button"
            onClick={() => onNavigate('organizer')}
            className={navLinkClass(activeRoute === 'organizer')}
          >
            Organizer Studio
          </button>
          <button
            type="button"
            onClick={() => onNavigate('scanner')}
            className={navLinkClass(activeRoute === 'scanner')}
          >
            Gate Scanner
          </button>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className={navLinkClass(activeRoute === 'admin')}
          >
            Admin
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          {currentUser ? (
            <button
              type="button"
              onClick={() => logoutMutation.mutate()}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#121210] hover:bg-[#2A2824] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign Out
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}
        </div>
      </div>

      {/* Mobile navigation strip */}
      <div className="md:hidden border-t border-[#E6E2DC] px-4 py-2 flex items-center gap-5 overflow-x-auto">
        <button
          type="button"
          onClick={() => onNavigate('discover')}
          className={navLinkClass(activeRoute === 'discover' || activeRoute === 'event')}
        >
          Discover
        </button>
        <button
          type="button"
          onClick={() => onNavigate('customer')}
          className={navLinkClass(activeRoute === 'customer')}
        >
          My Tickets
        </button>
        <button
          type="button"
          onClick={() => onNavigate('organizer')}
          className={navLinkClass(activeRoute === 'organizer')}
        >
          Organizer
        </button>
        <button
          type="button"
          onClick={() => onNavigate('scanner')}
          className={navLinkClass(activeRoute === 'scanner')}
        >
          Scanner
        </button>
        <button
          type="button"
          onClick={() => onNavigate('admin')}
          className={navLinkClass(activeRoute === 'admin')}
        >
          Admin
        </button>
      </div>
    </header>
  );
};
