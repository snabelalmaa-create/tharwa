import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import './styles.css';
import { AppProvider, useApp } from './app-context';
import { Loading, ToastProvider } from './components/ui';
import { Layout } from './components/Layout';
import { LoginPage, SetupPage, ChangePasswordPage } from './pages/Auth';
import { DashboardPage } from './pages/Dashboard';
import { BuildingViewPage } from './pages/BuildingView';
import { UnitsPage } from './pages/Units';
import { UnitDetailPage } from './pages/UnitDetail';
import { BuildingSettingsPage } from './pages/BuildingSettings';
import { UsersPage } from './pages/Users';
import { RolesPage } from './pages/Roles';
import { SettingsPage } from './pages/Settings';
import { AuditPage } from './pages/Audit';
import { TenantsPage, TenantDetailPage } from './pages/Tenants';
import { ContractsPage, NewContractPage, ContractDetailPage } from './pages/Contracts';
import { CollectionsPage, NewReceiptPage, ReceiptPage } from './pages/Collections';
import { ExpensesPage, ExpenseDetailPage, PaymentVoucherPage, VendorsPage, VendorDetailPage } from './pages/Finance';
import { AccountsPage, JournalPage, JournalEntryPage, FinancialReportsPage } from './pages/Accounting';
import { ReportsPage } from './pages/Reports';
import { GovernanceDetailPage, GovernancePage } from './pages/Governance';
import { NotificationsPage } from './pages/Notifications';
import { MaintenancePage, MaintenanceDetailPage } from './pages/Maintenance';
import { DepositVoucherPage } from './pages/Deposits';
import { AssistantPage } from './pages/Assistant';
import { IntegrationsPage } from './pages/Integrations';
import { PortalApp } from './pages/Portal';

function Guard({ perm, children }: { perm: string; children: React.ReactNode }) {
  const { can } = useApp();
  if (!can(perm)) return <div className="alert alert-error">ليست لديك صلاحية لعرض هذه الصفحة.</div>;
  return <>{children}</>;
}

function Root() {
  const { me, loading, can } = useApp();
  const loc = useLocation();
  // بوابة المستأجر: تطبيق مستقل بجلسته الخاصة، لا يعتمد على جلسة الإدارة
  if (loc.pathname === '/portal' || loc.pathname.startsWith('/portal/')) return <Routes><Route path="/portal/*" element={<PortalApp />} /></Routes>;
  if (loading) return <Loading />;
  if (!me) {
    return (
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (me.user.must_change_password) return <ChangePasswordPage forced />;
  const home = can('dashboard.view') ? <DashboardPage /> : can('building.view') ? <Navigate to="/building" replace /> : <div className="alert alert-info">مرحباً بك. لا توجد صفحات متاحة لدورك حالياً.</div>;
  return (
    <Layout>
      <Routes>
        <Route path="/" element={home} />
        <Route path="/building" element={<Guard perm="building.view"><BuildingViewPage /></Guard>} />
        <Route path="/apartments" element={<Guard perm="units.view"><UnitsPage type="apartment" /></Guard>} />
        <Route path="/shops" element={<Guard perm="units.view"><UnitsPage type="shop" /></Guard>} />
        <Route path="/units/:id" element={<Guard perm="units.view"><UnitDetailPage /></Guard>} />
        <Route path="/building/manage" element={<Guard perm="building.view"><BuildingSettingsPage /></Guard>} />
        <Route path="/tenants" element={<Guard perm="tenants.view"><TenantsPage /></Guard>} />
        <Route path="/tenants/:id" element={<Guard perm="tenants.view"><TenantDetailPage /></Guard>} />
        <Route path="/contracts" element={<Guard perm="contracts.view"><ContractsPage /></Guard>} />
        <Route path="/contracts/new" element={<Guard perm="contracts.create"><NewContractPage /></Guard>} />
        <Route path="/contracts/:id" element={<Guard perm="contracts.view"><ContractDetailPage /></Guard>} />
        <Route path="/collections" element={<Guard perm="collections.view"><CollectionsPage /></Guard>} />
        <Route path="/collections/new" element={<Guard perm="collections.create"><NewReceiptPage /></Guard>} />
        <Route path="/receipts/:id" element={<Guard perm="collections.view"><ReceiptPage /></Guard>} />
        <Route path="/expenses" element={<Guard perm="expenses.view"><ExpensesPage /></Guard>} />
        <Route path="/expenses/:id" element={<Guard perm="expenses.view"><ExpenseDetailPage /></Guard>} />
        <Route path="/payments/:id" element={<Guard perm="expenses.view"><PaymentVoucherPage /></Guard>} />
        <Route path="/deposits/:id" element={<Guard perm="contracts.view"><DepositVoucherPage /></Guard>} />
        <Route path="/vendors" element={<Guard perm="vendors.view"><VendorsPage /></Guard>} />
        <Route path="/vendors/:id" element={<Guard perm="vendors.view"><VendorDetailPage /></Guard>} />
        <Route path="/maintenance" element={<Guard perm="maintenance.view"><MaintenancePage /></Guard>} />
        <Route path="/maintenance/:id" element={<Guard perm="maintenance.view"><MaintenanceDetailPage /></Guard>} />
        <Route path="/accounting/accounts" element={<Guard perm="accounting.view"><AccountsPage /></Guard>} />
        <Route path="/accounting/journal" element={<Guard perm="accounting.view"><JournalPage /></Guard>} />
        <Route path="/accounting/journal/:id" element={<Guard perm="accounting.view"><JournalEntryPage /></Guard>} />
        <Route path="/accounting/reports" element={<Guard perm="accounting.view"><FinancialReportsPage /></Guard>} />
        <Route path="/users" element={<Guard perm="users.view"><UsersPage /></Guard>} />
        <Route path="/roles" element={<Guard perm="users.view"><RolesPage /></Guard>} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/audit" element={<Guard perm="audit.view"><AuditPage /></Guard>} />
        <Route path="/reports" element={<Guard perm="reports.view"><ReportsPage /></Guard>} />
        <Route path="/governance" element={<Guard perm="governance.view"><GovernancePage /></Guard>} />
        <Route path="/governance/:id" element={<Guard perm="governance.view"><GovernanceDetailPage /></Guard>} />
        <Route path="/assistant" element={<Guard perm="assistant.view"><AssistantPage /></Guard>} />
        <Route path="/integrations" element={<IntegrationsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/account/password" element={<ChangePasswordPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <ToastProvider>
          <Root />
        </ToastProvider>
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
