import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useSyncState } from '../hooks/useSyncState';
import { syncManager } from '../sync/manager';

export interface NavItem {
  to: string;
  label: string;
}

const STATE_LABEL = { idle: 'Synced', syncing: 'Syncing…', offline: 'Offline', error: 'Sync error' } as const;

export function Layout({ title, nav, children }: { title: string; nav: NavItem[]; children: ReactNode }) {
  const { state, pending, issues } = useSyncState();
  return (
    <div className="shell">
      <header className="topbar">
        <strong>{title}</strong>
        <button className={`sync sync-${state}`} onClick={() => syncManager.kick()} title="Sync now">
          {STATE_LABEL[state]}
          {pending > 0 && <span className="pill">{pending}</span>}
          {issues > 0 && <span className="pill pill-danger">{issues}!</span>}
        </button>
      </header>
      <main className="content">{children}</main>
      <nav className="tabbar">
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}>
            {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
