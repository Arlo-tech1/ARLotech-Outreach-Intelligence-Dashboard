import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import {
  LayoutDashboard,
  Users,
  FileText,
  Globe,
  Mail,
  MessageCircle,
  BarChart3,
  Activity,
  Settings,
  LogOut,
  Plane,
  Radio,
  Sparkles,
} from 'lucide-react'
import { useAuth } from '@/hooks/useAuthState'
import { useAccessibleDialog } from '@/hooks/useAccessibleDialog'
import { useUnreadReplyCount } from '@/hooks/useUnreadReplyCount'
import {
  ARLOTECH_BLACKSITE_LOGO_FILE,
  ARLOTECH_LOGO_FILE,
  getBrandAssetUrl,
} from '@/lib/brandAssets'

interface NavItem {
  label: string
  icon: React.ElementType
  path: string
  children?: NavItem[]
}

const navItems: NavItem[] = [
  { label: 'Dashboard', icon: LayoutDashboard, path: '/' },
  { label: 'Activity', icon: Activity, path: '/activity' },
  { label: 'Prospects', icon: Users, path: '/prospects' },
  { label: 'Website Analysis', icon: Globe, path: '/website-intelligence' },
  { label: 'Campaigns', icon: FileText, path: '/campaigns' },
  { label: 'Email Drafts', icon: Mail, path: '/email-drafts' },
  { label: 'Replies', icon: MessageCircle, path: '/replies' },
  { label: 'Follow-ups', icon: Plane, path: '/follow-ups' },
  { label: 'Analytics', icon: BarChart3, path: '/analytics' },
  { label: 'Growth Center', icon: Sparkles, path: '/growth-center' },
  { label: 'Settings', icon: Settings, path: '/settings' },
]

export function Sidebar({
  mobileOpen,
  setMobileOpen,
  onNavigate,
}: {
  mobileOpen: boolean
  setMobileOpen: (v: boolean) => void
  onNavigate: () => void
}) {
  const blacksite = (() => { try { return localStorage.getItem('arlotech-login-mode') === 'blacksite' } catch { return false } })()
  const displayLabels: Record<string, string> = blacksite ? { '/': 'Command Deck', '/activity': 'Operational Ledger', '/prospects': 'Target Registry', '/website-intelligence': 'Surface Recon', '/campaigns': 'Transmission Ops', '/email-drafts': 'Payload Lab', '/replies': 'Intercepts', '/follow-ups': 'Extraction Queue', '/analytics': 'Signal Analysis', '/growth-center': 'Growth Ops', '/settings': 'System Config' } : {}
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')
  const { signOut } = useAuth()
  const { data: unreadReplyCount = 0 } = useUnreadReplyCount()
  const sidebarRef = useAccessibleDialog<HTMLElement>(mobileOpen, () => setMobileOpen(false), true)

  const handleSignOut = async () => {
    setSigningOut(true)
    setSignOutError('')
    try {
      await signOut()
      onNavigate()
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <>
      <aside
        ref={sidebarRef}
        id="app-sidebar"
        className={`app-sidebar fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform duration-300 lg:relative lg:inset-y-auto lg:left-auto lg:translate-x-0 ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
        aria-label="Main navigation"
        role={mobileOpen ? 'dialog' : undefined}
        aria-modal={mobileOpen ? true : undefined}
        aria-hidden={!mobileOpen ? undefined : false}
        tabIndex={mobileOpen ? -1 : undefined}
      >
        <div className="sidebar-brand-row flex items-center justify-between h-20 px-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <img
              src={getBrandAssetUrl(blacksite ? ARLOTECH_BLACKSITE_LOGO_FILE : ARLOTECH_LOGO_FILE)}
              alt="Arlotech Digital Solutions"
              className="sidebar-brand-image"
            />
            <span className="sidebar-brand-copy text-sm font-bold text-slate-800">
              <>ARLOTECH<span>DIGITAL SOLUTIONS</span></>
            </span>
          </div>
          <button
            type="button"
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close sidebar"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="sidebar-section-label">{blacksite ? 'OPERATIONAL SECTORS' : 'WORKSPACE'}</div>
        <div className="sidebar-nav flex-1 py-2 px-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => (
            <div key={item.path}>
              <NavLink
                to={item.path}
                title={undefined}
                className={({ isActive }) =>
                  `flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors justify-start ${
                    isActive
                      ? 'bg-arlotech text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
                onClick={() => {
                  onNavigate()
                  setMobileOpen(false)
                }}
              >
                <item.icon className="h-4 w-4" />
                <span className="min-w-0 flex-1 truncate">{displayLabels[item.path] || item.label}</span>
                {item.path === '/replies' && unreadReplyCount > 0 && (
                  <span className="inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white" aria-label={`${unreadReplyCount} unread replies`}>
                    {unreadReplyCount > 99 ? '99+' : unreadReplyCount}
                  </span>
                )}
              </NavLink>
            </div>
          ))}
        </div>

        <div className="sidebar-footer p-4 border-t border-slate-200">
          {blacksite && <div className="sidebar-node"><Radio size={14} /><span><strong>GHOST NODE 09</strong><small>SIGNAL OBFUSCATED</small></span><i /></div>}
          {signOutError && (
            <p className="mb-2 text-xs text-red-600" role="alert">
              {signOutError}
            </p>
          )}
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            <LogOut className="h-4 w-4" />
            <span>{signingOut ? (blacksite ? 'Terminating session…' : 'Logging out...') : (blacksite ? 'Terminate Session' : 'Log out')}</span>
          </button>
        </div>

      </aside>
    </>
  )
}
