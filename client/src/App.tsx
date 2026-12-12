import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { LoginScreen } from './components/LoginScreen';
import { useWealth, WealthProvider } from './context/WealthContext';
import { ChartsPage } from './pages/ChartsPage';
import { DebtsPage } from './pages/DebtsPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { MilestonesPage } from './pages/MilestonesPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { UpdateSnapshotPage } from './pages/UpdateSnapshotPage';

function AuthenticatedRouter() {
  const { authStatus, loadingData, settings } = useWealth();

  if (authStatus === 'checking' || (authStatus === 'authenticated' && loadingData && !settings)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
        Loading vault...
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return <LoginScreen />;
  }

  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/charts" element={<ChartsPage />} />
        <Route path="/update" element={<UpdateSnapshotPage />} />
        <Route path="/debts" element={<DebtsPage />} />
        <Route path="/milestones" element={<MilestonesPage />} />
        <Route path="/expenses" element={<ExpensesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <WealthProvider>
        <AuthenticatedRouter />
      </WealthProvider>
    </BrowserRouter>
  );
}
