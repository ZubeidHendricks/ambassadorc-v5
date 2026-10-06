import { Routes, Route, Navigate } from 'react-router-dom'
import Layout from '@/components/layout/Layout'
import ProtectedRoute from '@/components/ProtectedRoute'
import Landing from '@/pages/Landing'
import Login from '@/pages/Login'
import SetupAdmin from '@/pages/SetupAdmin'
import Dashboard from '@/pages/Dashboard'
import SubmitReferrals from '@/pages/SubmitReferrals'
import ReferralHistory from '@/pages/ReferralHistory'
import Profile from '@/pages/Profile'
import Leaderboard from '@/pages/Leaderboard'
import Payments from '@/pages/Payments'

// Admin pages
import AdminDashboard from '@/pages/admin/AdminDashboard'
import Clients from '@/pages/admin/Clients'
import ClientDetail from '@/pages/admin/ClientDetail'
import PremiumChanges from '@/pages/admin/PremiumChanges'
import Policies from '@/pages/admin/Policies'
import Sales from '@/pages/admin/Sales'
import QualityAssurance from '@/pages/admin/QualityAssurance'
import Agents from '@/pages/admin/Agents'
import AiAgents from '@/pages/admin/AiAgents'
import Workflows from '@/pages/admin/Workflows'
import WorkflowDetail from '@/pages/admin/WorkflowDetail'
import WorkflowInstance from '@/pages/admin/WorkflowInstance'
import Documents from '@/pages/admin/Documents'
import SmsCenter from '@/pages/admin/SmsCenter'
import Integrations from '@/pages/admin/Integrations'
import SecurityHandbook from '@/pages/admin/SecurityHandbook'
import SqlQuery from '@/pages/admin/SqlQuery'
import SyncDashboard from '@/pages/admin/SyncDashboard'
import Reports from '@/pages/admin/Reports'
import ExportStatus from '@/pages/admin/ExportStatus'
import AmbassadorBackend from '@/pages/admin/AmbassadorBackend'
import DiallerManagement from '@/pages/admin/DiallerManagement'
import AgentDialler from '@/pages/admin/AgentDialler'
import RepairQueue from '@/pages/admin/RepairQueue'
import LeadPipeline from '@/pages/admin/LeadPipeline'
import LeadsAll from '@/pages/admin/LeadsAll'
import LeadDetail from '@/pages/admin/LeadDetail'
import MasterRegisters from '@/pages/admin/MasterRegisters'
import AskRegisters from '@/pages/admin/AskRegisters'
import PipelineAnalytics from '@/pages/admin/PipelineAnalytics'

export default function App() {
  return (
    <Layout>
      <Routes>
        {/* Public routes */}
        <Route path="/" element={<Landing />} />
        <Route path="/register" element={<Navigate to="/login" replace />} />
        <Route path="/login" element={<Login />} />
        <Route path="/setup-admin" element={<SetupAdmin />} />

        {/* Protected routes */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/referrals"
          element={
            <ProtectedRoute>
              <SubmitReferrals />
            </ProtectedRoute>
          }
        />
        <Route
          path="/referrals/history"
          element={
            <ProtectedRoute>
              <ReferralHistory />
            </ProtectedRoute>
          }
        />
        <Route
          path="/leads"
          element={
            <ProtectedRoute>
              <Navigate to="/referrals" replace />
            </ProtectedRoute>
          }
        />
        <Route
          path="/leads/history"
          element={
            <ProtectedRoute>
              <Navigate to="/referrals/history" replace />
            </ProtectedRoute>
          }
        />
        <Route
          path="/profile"
          element={
            <ProtectedRoute>
              <Profile />
            </ProtectedRoute>
          }
        />
        <Route
          path="/leaderboard"
          element={
            <ProtectedRoute>
              <Leaderboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/payments"
          element={
            <ProtectedRoute>
              <Payments />
            </ProtectedRoute>
          }
        />

        {/* Agent routes (AGENT + QA_OFFICER + ADMIN) */}
        <Route
          path="/admin/clients"
          element={
            <ProtectedRoute allowedRoles={['AGENT', 'QA_OFFICER', 'ADMIN']}>
              <Clients />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/clients/:id"
          element={
            <ProtectedRoute allowedRoles={['AGENT', 'QA_OFFICER', 'ADMIN']}>
              <ClientDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/sales"
          element={
            <ProtectedRoute allowedRoles={['AGENT', 'QA_OFFICER', 'ADMIN']}>
              <Sales />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/commissions"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Navigate to="/admin/ambassador-backend" replace />
            </ProtectedRoute>
          }
        />

        {/* QA routes (QA_OFFICER + ADMIN) */}
        <Route
          path="/admin/qa"
          element={
            <ProtectedRoute allowedRoles={['QA_OFFICER', 'ADMIN']}>
              <QualityAssurance />
            </ProtectedRoute>
          }
        />

        {/* Admin-only routes */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <AdminDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/products"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Navigate to="/admin/premium-changes?tab=products" replace />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/premium-changes"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <PremiumChanges />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/policies"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <Policies />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/agents"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Agents />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/ai-agents"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AiAgents />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/workflows"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Workflows />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/workflows/instances/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <WorkflowInstance />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/workflows/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <WorkflowDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/documents"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <Documents />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/sms"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <SmsCenter />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/integrations"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Integrations />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/security-handbook"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <SecurityHandbook />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/sql"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <SqlQuery />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/sync"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <SyncDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/reports"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <Reports />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/export-status"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <ExportStatus view="combined" />
            </ProtectedRoute>
          }
        />
        <Route path="/admin/daily-export" element={<ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}><ExportStatus view="daily-export" /></ProtectedRoute>} />
        <Route path="/admin/provider-feedback" element={<ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}><ExportStatus view="provider-feedback" /></ProtectedRoute>} />
        <Route path="/admin/master-records" element={<ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}><ExportStatus view="master-records" /></ProtectedRoute>} />
        <Route path="/admin/analytics" element={<ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}><PipelineAnalytics /></ProtectedRoute>} />
        <Route
          path="/admin/ambassador-backend"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AmbassadorBackend />
            </ProtectedRoute>
          }
        />

        {/* Dialler routes */}
        <Route
          path="/admin/dialler"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <DiallerManagement />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/agent-diallist"
          element={
            <ProtectedRoute allowedRoles={['AGENT', 'ADMIN']}>
              <AgentDialler />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/my-repairs"
          element={
            <ProtectedRoute allowedRoles={['AGENT', 'ADMIN', 'QA_OFFICER']}>
              <RepairQueue />
            </ProtectedRoute>
          }
        />

        <Route
          path="/admin/leads"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <LeadsAll />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/leads/:id"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <LeadDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/lead-pipeline"
          element={
            <ProtectedRoute allowedRoles={['ADMIN', 'QA_OFFICER']}>
              <LeadPipeline />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/master-registers"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <MasterRegisters />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/ask-registers"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AskRegisters />
            </ProtectedRoute>
          }
        />

        {/* Catch-all */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  )
}
