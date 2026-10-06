import { useLocation } from 'react-router-dom'
import { useAuth } from '@/context/AuthContext'
import { Menu, Search, Bell } from 'lucide-react'
import { getSalesTab, salesTabs } from '@/lib/sales-navigation'

const routeTitles: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/referrals': 'Submit Referral',
  '/referrals/history': 'Referral History',
  '/leaderboard': 'Leaderboard',
  '/profile': 'Profile',
  '/admin': 'Admin Dashboard',
  '/admin/clients': 'Clients',
  '/admin/products': 'Premium Rates',
  '/admin/policies': 'Policies',
  '/admin/sales': 'Sales Pipeline',
  '/admin/qa': 'Quality Assurance',
  '/admin/agents': 'Agent Management',
  '/admin/ai-agents': 'AI Agents',
  '/admin/workflows': 'Workflows',
  '/admin/integrations': 'Integrations',
  '/admin/security-handbook': 'Security Handbook',
  '/admin/documents': 'Documents',
  '/admin/sms': 'SMS Center',
  '/admin/premium-changes': 'Premium Rates',
  '/admin/sql': 'SQL Console',
  '/admin/sync': 'Source Data Sync',
  '/admin/reports': 'Operations Exports',
  '/admin/export-status': 'Export & Provider Operations',
  '/admin/daily-export': 'Daily Export',
  '/admin/provider-feedback': 'Provider Feedback',
  '/admin/master-records': 'Master Records',
  '/admin/analytics': 'Pipeline Analytics',
  '/admin/leads': 'All Leads',
  '/admin/lead-pipeline': 'Lead Pipeline',
  '/admin/dialler': 'Lead Dialler',
  '/admin/agent-diallist': 'My Dial List',
  '/admin/my-repairs': 'My Bank Repairs',
  '/admin/ambassador-backend': 'Referral Activation Operations',
  '/admin/master-registers': 'Master Registers',
  '/payments': 'My Payments',
}

interface HeaderProps {
  onMobileMenuToggle: () => void
  onDesktopMenuToggle: () => void
  sidebarHidden: boolean
  mobileOpen: boolean
  onCommandPaletteOpen: () => void
}

export default function Header({ onMobileMenuToggle, onDesktopMenuToggle, sidebarHidden, mobileOpen, onCommandPaletteOpen }: HeaderProps) {
  const { user } = useAuth()
  const location = useLocation()

  const pageTitle = location.pathname === '/admin/sales'
    ? salesTabs.find(tab => tab.value === getSalesTab(location.search))!.label
    : routeTitles[location.pathname]
      ?? (location.pathname.startsWith('/admin/leads/') ? 'Lead Journey' : 'CORTEX')

  if (!user) return null

  return (
    <header className="win11-mica sticky top-0 z-20 h-[56px]">
      <div className="flex h-full items-center justify-between px-5 lg:px-6 gap-4">

        {/* Left — hamburger + page title */}
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onDesktopMenuToggle}
            className="hidden md:inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-gray-600 hover:bg-black/[0.06] hover:text-gray-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label={sidebarHidden ? 'Show navigation menu' : 'Hide navigation menu'}
            title={sidebarHidden ? 'Show navigation menu' : 'Hide navigation menu'}
            aria-expanded={!sidebarHidden}
            aria-controls="desktop-navigation"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onMobileMenuToggle}
            className="md:hidden inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-gray-600 hover:bg-black/[0.06] hover:text-gray-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            aria-controls="mobile-navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="truncate text-[15px] font-semibold text-gray-900 tracking-tight">{pageTitle}</h1>
        </div>

        {/* Center — search pill */}
        <button
          onClick={onCommandPaletteOpen}
          className="hidden sm:flex flex-1 max-w-sm items-center gap-2.5 rounded-3xl border border-black/[0.08] bg-white/60 px-4 py-2 text-sm text-gray-400 shadow-sm hover:bg-white/90 hover:border-black/[0.12] hover:text-gray-500 transition-all"
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-gray-400" />
          <span className="flex-1 text-left text-[13px]">Search…</span>
          <kbd className="hidden lg:inline-flex h-5 items-center gap-0.5 rounded-lg border border-gray-200 bg-white px-1.5 text-[10px] font-mono text-gray-400 shadow-sm">
            ⌘K
          </kbd>
        </button>

        {/* Right — icons + avatar */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={onCommandPaletteOpen}
            className="sm:hidden rounded-xl p-1.5 text-gray-400 hover:bg-black/[0.06] transition-colors"
            aria-label="Search"
          >
            <Search className="h-4 w-4" />
          </button>

          <button className="relative rounded-xl p-1.5 text-gray-400 hover:bg-black/[0.06] hover:text-gray-600 transition-colors">
            <Bell className="h-4 w-4" />
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-red-500 shadow-sm" />
          </button>

          <div
            className="flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-bold text-white shadow-sm ring-2 ring-white"
            style={{ background: '#0067C0' }}
          >
            {user.firstName?.[0]}{user.lastName?.[0]}
          </div>
        </div>
      </div>
    </header>
  )
}
