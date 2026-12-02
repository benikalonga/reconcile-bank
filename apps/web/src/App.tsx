import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout, type NavItem } from './components/Layout';
import { Cashbook } from './pages/Cashbook';
import { Dashboard } from './pages/Dashboard';
import { Matching } from './pages/Matching';
import { Reconciliations } from './pages/Reconciliations';
import { Settings } from './pages/Settings';
import { Statements } from './pages/Statements';
import { SyncIssues } from './pages/SyncIssues';

const NAV: NavItem[] = [
  { to: '/', label: 'Cash position' },
  { to: '/statements', label: 'Statements' },
  { to: '/cashbook', label: 'Cash book' },
  { to: '/matching', label: 'Matching' },
  { to: '/reconciliations', label: 'Reconciliations' },
  { to: '/sync', label: 'Sync' },
  { to: '/settings', label: 'Settings' },
];

export function App() {
  return (
    <Layout title="Reconcile" nav={NAV}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/statements" element={<Statements />} />
        <Route path="/cashbook" element={<Cashbook />} />
        <Route path="/matching" element={<Matching />} />
        <Route path="/reconciliations" element={<Reconciliations />} />
        <Route path="/sync" element={<SyncIssues />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
