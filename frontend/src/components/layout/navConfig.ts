import type { UserRole } from '@/lib/api'
import {
  LayoutDashboard,
  Users,
  UserPlus,
  Shield,
  FileText,
  CheckSquare,
  UserCheck,
  Bot,
  GitBranch,
  DollarSign,
  Plug,
  Trophy,
  Send,
  History,
  Terminal,
  Code2,
  ArrowLeftRight,
  Wallet,
  FileBarChart,
  FileCheck2,
  FileDown,
  ClipboardCheck,
  Database,
  BarChart3,
  Archive,
  SearchCheck,
  Landmark,
  PhoneCall,
  Phone,
  Kanban,
  type LucideIcon,
} from 'lucide-react'

export type AppRole = UserRole

export interface NavItemConfig {
  to: string
  label: string
  icon: LucideIcon
  roles?: AppRole[]
  children?: NavItemConfig[]
}

export interface NavSectionConfig {
  id: string
  title: string
  hidden?: boolean
  items: NavItemConfig[]
  roles?: AppRole[]
}

export const sections: NavSectionConfig[] = [
  {
    id: 'personal',
    title: 'Personal',
    roles: ['AMBASSADOR', 'AGENT'],
    items: [
      { to: '/dashboard', label: 'My Dashboard', icon: LayoutDashboard },
      { to: '/referrals/history', label: 'Referral History', icon: History },
      { to: '/payments', label: 'My Payments', icon: Wallet },
      { to: '/leaderboard', label: 'Leaderboard', icon: Trophy },
    ],
  },
  {
    id: 'workspace-home',
    title: 'Workspace Home',
    roles: ['ADMIN'],
    items: [
      { to: '/admin/ask-registers', label: 'Ask CORTEX', icon: SearchCheck },
      { to: '/admin', label: 'Operations Overview', icon: LayoutDashboard },
    ],
  },
  {
    id: 'marketing-agents',
    title: 'Marketing & Ambassador App',
    hidden: true,
    roles: ['ADMIN', 'QA_OFFICER', 'AGENT', 'AMBASSADOR'],
    items: [
      { to: '/admin', label: 'Marketing Overview', icon: LayoutDashboard, roles: ['QA_OFFICER'] },
      { to: '/admin/agents', label: 'Agent Management', icon: UserCheck, roles: ['ADMIN'] },
      { to: '/referrals', label: 'Submit Referrals', icon: Send, roles: ['AMBASSADOR', 'AGENT'] },
      { to: '/admin/ambassador-backend', label: 'Ambassador Backend', icon: Landmark, roles: ['ADMIN'] },
      { to: '/admin/leads', label: 'All Leads', icon: PhoneCall, roles: ['ADMIN', 'QA_OFFICER'] },
      { to: '/admin/lead-pipeline', label: 'Lead Pipeline', icon: Kanban, roles: ['ADMIN', 'QA_OFFICER'] },
      { to: '/admin/dialler', label: 'Lead Dialler (Admin)', icon: PhoneCall, roles: ['ADMIN'] },
      { to: '/admin/agent-diallist', label: 'My Dial List', icon: Phone, roles: ['AGENT'] },
      { to: '/admin/my-repairs', label: 'Bank Repair Queue', icon: Landmark, roles: ['AGENT', 'QA_OFFICER', 'ADMIN'] },
    ],
  },
  {
    id: 'sales-operations',
    title: 'Sales Operations Workflow',
    roles: ['AGENT', 'QA_OFFICER', 'ADMIN'],
    items: [
      { to: '/admin/sales?tab=dashboard', label: 'Sales Dashboard', icon: LayoutDashboard },
      { to: '/admin/sales?tab=capture', label: 'Sales Capture', icon: UserPlus },
      { to: '/admin/sales?tab=pipeline', label: 'Sales Pipeline', icon: Kanban },
      { to: '/admin/qa', label: 'QA Validation', icon: ClipboardCheck, roles: ['QA_OFFICER', 'ADMIN'] },
      {
        to: '/admin/daily-export',
        label: 'LifeSaver Daily Processing',
        icon: FileCheck2,
        roles: ['QA_OFFICER', 'ADMIN'],
        children: [
          { to: '/admin/daily-export', label: 'Daily Export', icon: FileCheck2 },
          { to: '/admin/provider-feedback', label: 'Provider Feedback', icon: FileDown },
          { to: '/admin/master-records', label: 'Master Records', icon: Database },
        ],
      },
      { to: '/admin/analytics', label: 'Pipeline Analytics', icon: BarChart3, roles: ['QA_OFFICER', 'ADMIN'] },
    ],
  },
  {
    id: 'client-communications',
    title: 'Client Communications',
    roles: ['QA_OFFICER', 'ADMIN'],
    items: [
      { to: '/admin/documents', label: 'Document Delivery', icon: FileText },
    ],
  },
  {
    id: 'system-admin',
    title: 'System Admin',
    roles: ['ADMIN'],
    items: [
      { to: '/admin/premium-changes', label: 'Premium Rates', icon: DollarSign },
      { to: '/admin/reports', label: 'Operations Exports', icon: FileBarChart },
      {
        to: '/admin/ai-agents',
        label: 'Development',
        icon: Code2,
        children: [
          { to: '/admin/ai-agents', label: 'AI Agents', icon: Bot },
          { to: '/admin/workflows', label: 'Workflows', icon: GitBranch },
          { to: '/admin/integrations', label: 'Integrations', icon: Plug },
          { to: '/admin/sql', label: 'SQL Console', icon: Terminal },
          { to: '/admin/sync', label: 'Source Data Sync', icon: ArrowLeftRight },
        ],
      },
      { to: '/admin/master-registers', label: 'Historical Registers', icon: Archive },
      { to: '/admin/security-handbook', label: 'Security Handbook', icon: Shield },
    ],
  },
]