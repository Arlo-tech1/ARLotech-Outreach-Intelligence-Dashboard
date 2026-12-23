import { useLocalDay } from '@/hooks/useLocalDay'
import { format } from 'date-fns'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Card } from '@/components/ui/Card'
import { useState } from 'react'
import { ArrowUpRight, ArrowRight, Users, Mail, MessageCircle, UserCheck, Download, Plus, Globe, Clock, AlertCircle, ChevronRight } from 'lucide-react'
import { loadPages } from '@/lib/pages'
import { latestReports, retryKind, deliverySummary, type AuditSummary } from '@/lib/workspaceStatus'
import { ActivityFeed } from '@/components/dashboard/ActivityFeed'
import { ProspectTable } from '@/components/dashboard/ProspectTable'
import { getCurrentUserId, supabase } from '@/lib/supabase'
import { type DashboardMetrics } from '@/types'
import { toast } from 'sonner'
import { exportDashboardPdf } from '@/lib/exportPdf'
import { calculateReplyRate, type EmailMetricMessage } from '@/lib/emailMetrics'

type DashboardAuditRow = AuditSummary & {
  visual_status?: string | null
  id: string
  overall_score: number | null
  analyzed_at: string | null
  analysis_status: string
}

export function DashboardPage() {
  const today = useLocalDay()
  const navigate = useNavigate()
  const [period, setPeriod] = useState(30)
  const blacksite = (() => {
    try {
      return localStorage.getItem('arlotech-login-mode') === 'blacksite'
    } catch {
      return false
    }
  })()
  const {
    data: metrics,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['/dashboard/metrics'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const [
        { count: totalProspects, error: prospectsError },
        { count: contactedProspects, error: contactedError },
        { count: sentEmails, error: sentError },
        { count: receivedReplies, error: repliesError },
        { count: followUpsDue, error: followUpsError },
        { data: statusRows, error: statusError },
        messageHistory,
      ] = await Promise.all([
        supabase.from('prospects').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        supabase
          .from('prospects')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .not('last_contacted_at', 'is', null),
        supabase
          .from('email_messages')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('direction', 'outbound')
          .in('status', ['sent', 'delivery_delayed', 'delivered', 'bounced', 'complained', 'suppressed', 'failed']),
        supabase
          .from('email_messages')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('direction', 'inbound'),
        supabase.from('follow_up_sequences').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'Active').lte('next_action_at', new Date().toISOString()),
        supabase.from('prospects').select('status').eq('user_id', userId),
        loadPages<EmailMetricMessage & { id: string; sent_at: string | null }>((a,b) => supabase.from('email_messages')
          .select('id,direction,status,thread_id,prospect_id,recipient_email,sender_email,sent_at').eq('user_id',userId).order('id').range(a,b)),
      ])
      const queryError = prospectsError || contactedError || sentError || repliesError || followUpsError || statusError
      if (queryError) throw queryError
      return {
        total_prospects: totalProspects ?? 0,
        prospects_contacted: contactedProspects ?? 0,
        emails_sent: sentEmails ?? 0,
        reply_rate: calculateReplyRate(messageHistory),
        delivery: deliverySummary(messageHistory),
        replies_received: receivedReplies ?? 0,
        interested_prospects: (statusRows || []).filter((row: { status: string }) => row.status === 'Interested').length,
        follow_ups_due: followUpsDue ?? 0,
        meetings_booked: (statusRows || []).filter((row: { status: string }) => row.status === 'Meeting Booked').length,
        clients_won: (statusRows || []).filter((row: { status: string }) => row.status === 'Won').length,
      } satisfies DashboardMetrics & { delivery: ReturnType<typeof deliverySummary> }
    },
  })

  const {
    data: prospects,
    isLoading: prospectsLoading,
  } = useQuery({
    queryKey: ['/prospects', 'dashboard-preview'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const { data, error } = await supabase
        .from('prospects')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(5)
      if (error) throw error
      return data
    },
  })

  const { data: auditSnapshot, isLoading: auditsLoading } = useQuery({
    queryKey: ['/dashboard/audit-snapshot'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const records = await loadPages<DashboardAuditRow>((a,b) => supabase.from('website_analyses')
        .select('id,prospect_id,website_url,overall_score,analyzed_at,analysis_status,created_at,visual_status:analysis_details->visual_audit->>status')
        .eq('user_id', userId).order('analyzed_at', { ascending: false, nullsFirst: false }).order('id').range(a,b))
      const complete = records.filter(r => r.analysis_status === 'completed')
      const auditRows = complete.slice(0,100)
      const latest = latestReports(records.map(r => ({ ...r, analysis_details: { visual_audit: { status: r.visual_status || undefined } } })))
      const technical = latest.filter(r => retryKind(r) === 'technical').length
      const visual = latest.filter(r => retryKind(r) === 'visual').length
      const scored = auditRows.filter((item) => typeof item.overall_score === 'number')
      const average = scored.length ? scored.reduce((sum, item) => sum + Number(item.overall_score), 0) / scored.length : null
      return { total: complete.length, technical, visual, average, latest: auditRows[0]?.analyzed_at ?? null }
    },
  })

  const {
    data: activity,
    isLoading: activityLoading,
  } = useQuery({
    queryKey: ['/activity'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const { data, error } = await supabase
        .from('activity_logs')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(10)
      if (error) throw error
      return data
    },
  })

  if (isLoading || prospectsLoading || activityLoading) {
    if (blacksite) {
      return (
        <div className="blacksite-deck" role="status">
          <div className="blacksite-kicker"><span /> REBUILDING COMMAND DECK</div>
          <div className="blacksite-metric-grid">
            {[1, 2, 3, 4].map((number) => (
              <div className="blacksite-metric animate-pulse" key={number}>
                <strong>--</strong>
                <span className="blacksite-metric-label">LOADING TELEMETRY</span>
              </div>
            ))}
          </div>
          <div className="blacksite-panel h-64 animate-pulse" />
        </div>
      )
    }
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 animate-pulse rounded bg-slate-200" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-28 animate-pulse rounded bg-slate-200" />
          ))}
        </div>
        <div className="h-96 animate-pulse rounded bg-slate-200" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="text-center py-12">
        <p className="text-sm text-slate-500">Failed to load dashboard</p>
        <p className="text-sm text-slate-400 mt-1">{error.message}</p>
      </div>
    )
  }

  if (blacksite) {
    const metricsRows = [
      { code: 'TGT', label: 'REGISTERED TARGETS', value: metrics?.total_prospects ?? 0, note: 'TARGET RECORDS' },
      { code: 'OUT', label: 'OUTBOUND CONTACTS', value: metrics?.prospects_contacted ?? 0, note: 'CONTACTED RECORDS' },
      { code: 'TX', label: 'OUTBOUND SUBMISSIONS', value: metrics?.emails_sent ?? 0, note: 'PROVIDER STATUS TRACKED WHEN AVAILABLE' },
      { code: 'RX', label: 'INBOUND SIGNALS', value: metrics?.replies_received ?? 0, note: 'REPLIES RECEIVED' },
    ]
    return (
      <div className="blacksite-deck">
        <section className="blacksite-deck-heading">
          <div>
            <div className="blacksite-kicker"><span /> OPERATIONS CONTROL // AUTHORIZED SESSION</div>
            <h1>COMMAND DECK</h1>
            <p>Field intelligence overview <b> / </b> campaign telemetry and contact activity</p>
          </div>
          <button
            type="button"
            className="blacksite-export"
            onClick={() => void exportDashboardPdf(metrics, prospects || [], activity || [])
              .then(() => toast.success('Intelligence brief exported'))
              .catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'Could not export the intelligence brief.'))}
          >
            <span>↓</span> EXPORT INTELLIGENCE BRIEF
          </button>
        </section>

        <section className="blacksite-metric-grid" aria-label="Operational metrics">
          {metricsRows.map((item, index) => (
            <article className="blacksite-metric" key={item.code}>
              <div className="blacksite-metric-top"><span>{item.code} // 0{index + 1}</span><i /></div>
              <strong>{item.value.toLocaleString()}</strong>
              <span className="blacksite-metric-label">{item.label}</span>
              <small>{item.note}</small>
              <div className="blacksite-metric-line">
                <i style={{ width: `${Math.min(100, Number(item.value) > 0 ? 24 + Number(item.value) % 76 : 4)}%` }} />
              </div>
            </article>
          ))}
        </section>

        <section className="blacksite-deck-grid">
          <article className="blacksite-panel blacksite-activity-panel">
            <header className="blacksite-panel-head">
              <div><span className="blacksite-panel-index">01 / LIVE FEED</span><h2>OPERATIONAL LEDGER</h2></div>
              <span className="blacksite-live-tag"><i /> LIVE</span>
            </header>
            <div className="blacksite-panel-body"><ActivityFeed activity={activity || []} /></div>
            <footer className="blacksite-panel-foot">
              <span>EVENT STREAM // RECENT 10</span>
              <button type="button" onClick={() => navigate('/activity')}>OPEN FULL LEDGER ↗</button>
            </footer>
          </article>
          <article className="blacksite-panel blacksite-target-panel">
            <header className="blacksite-panel-head">
              <div><span className="blacksite-panel-index">02 / FIELD RECORDS</span><h2>RECENT TARGET DOSSIERS</h2></div>
              <span className="blacksite-record-count">{(prospects || []).length.toString().padStart(2, '0')} RECORDS</span>
            </header>
            <div className="blacksite-panel-body"><ProspectTable prospects={prospects || []} compact /></div>
            <footer className="blacksite-panel-foot">
              <span>REGISTRY // MOST RECENT</span>
              <button type="button" onClick={() => navigate('/prospects')}>ACCESS REGISTRY ↗</button>
            </footer>
          </article>
        </section>
        <section className="blacksite-panel blacksite-conversion-panel">
          <header className="blacksite-panel-head"><div><span className="blacksite-panel-index">03 / CONVERSION SIGNALS</span><h2>PIPELINE MOMENTUM</h2></div><span className="blacksite-record-count">LIVE COUNTS</span></header>
          <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-4">
            {[['INTERESTED', metrics?.interested_prospects ?? 0], ['MEETINGS', metrics?.meetings_booked ?? 0], ['WON', metrics?.clients_won ?? 0], ['FOLLOW-UPS DUE', metrics?.follow_ups_due ?? 0]].map(([label, value]) => <div key={label} className="rounded border border-white/10 bg-black/20 p-3"><strong className="block text-2xl text-amber-300">{value}</strong><span className="text-[10px] tracking-widest text-slate-400">{label}</span></div>)}
          </div>
          <footer className="blacksite-panel-foot"><span>PRIORITIZE REPLIES AND OVERDUE FOLLOW-UPS</span><button type="button" onClick={() => navigate('/follow-ups')}>OPEN FOLLOW-UP QUEUE ↗</button></footer>
        </section>

        <div className="blacksite-deck-footer">
          <span>ARLOTECH DIGITAL SOLUTIONS</span>
          <span>NODE 09 <i /> SESSION ACTIVE</span>
          <span>END OF OVERVIEW</span>
        </div>
      </div>
    )
  }

  const delivery = metrics.delivery as ReturnType<typeof deliverySummary>
  const dayCounts = new Map<string, number>()
  for (const message of delivery.messages) {
    if (!message.sent_at) continue
    const date = new Date(message.sent_at).toDateString()
    dayCounts.set(date, (dayCounts.get(date) || 0) + 1)
  }
  const dates = Array.from({ length: period }, (_, index) => {
    const date = new Date(today)
    date.setDate(date.getDate() - period + index + 1)
    return { label: format(date, 'd MMM'), n: dayCounts.get(date.toDateString()) || 0 }
  })
  const peak = Math.max(1, ...dates.map(d => d.n))
  const sum = dates.reduce((total, day) => total + day.n, 0)
  const cards = [
    { title: 'Prospects', value: metrics.total_prospects, icon: Users, path: '/prospects', detail: 'All saved contacts' },
    { title: 'Contacted', value: metrics.prospects_contacted, icon: UserCheck, path: '/prospects', detail: 'Prospects contacted' },
    { title: 'Emails sent', value: metrics.emails_sent, icon: Mail, path: '/growth-center', detail: delivery.counts.delivered + ' confirmed delivered' },
    { title: 'Replies', value: metrics.replies_received, icon: MessageCircle, path: '/replies', detail: metrics.reply_rate + '% reply rate' },
  ]
  return (
    <div className="space-y-5">
      <header className="work-heading">
        <div><h1>Dashboard</h1><p>Outreach activity and tasks that need your attention.</p></div>
        <div className="flex flex-wrap gap-2">
          <button className="work-quiet" type="button" onClick={() => void exportDashboardPdf(metrics, prospects || [], activity || [])
            .then(() => toast.success('Exported as PDF'))
            .catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'Could not export the PDF.'))}>
            <Download size={16}/> Export PDF
          </button>
          <button type="button" className="work-action" onClick={() => navigate('/prospects/new')}><Plus size={17}/> Add prospect</button>
        </div>
      </header>

      <div className="work-stats">
        {cards.map(c => <button key={c.title} className="work-panel work-stat" onClick={() => navigate(c.path)}>
          <span><c.icon size={17}/>{c.title}<ArrowUpRight size={15}/></span><strong>{c.value.toLocaleString()}</strong><small>{c.detail}</small>
        </button>)}
      </div>
      <div className="work-split">
        <section className="work-panel">
          <div className="work-heading">
            <div><h2>Email activity</h2><p>{sum} submitted over {period} days</p></div>
            <select aria-label="Activity period" value={period} onChange={e=>setPeriod(Number(e.target.value))}>
              {[7,30,60].map(n=><option key={n} value={n}>Last {n} days</option>)}
            </select>
          </div>
          <div className="work-chart" aria-label="Daily email submissions">
            {dates.map((day, i) => <div key={day.label} className="work-bar" tabIndex={day.n ? 0 : undefined} aria-label={day.label + ' · ' + day.n + ' submitted'}>
              <i style={{ height: day.n ? (day.n / peak * 87) + '%' : '2px', opacity: day.n ? 1 : .13 }}/>
              <b>{day.label} · {day.n}</b>
              {(i === 0 || i === period-1 || i === Math.floor(period/2)) && <small>{day.label}</small>}
            </div>)}
            {!sum && <span>No emails submitted in this period</span>}
          </div>
          <div className="work-heading"><small>Each bar shows one day of submissions.</small><button className="work-link" onClick={() => navigate('/analytics')}>Analytics <ArrowRight size={14}/></button></div>
        </section>
        <section className="work-panel">
          <h2>Needs attention</h2>
          <div className="work-tasks">{[
            { title: 'Unconfirmed delivery', count: delivery.counts.sent, path: '/growth-center', icon: Mail },
            { title: 'Failed technical audits', count: auditSnapshot?.technical, path: '/website-intelligence?filter=technical', icon: AlertCircle },
            { title: 'Failed visual reviews', count: auditSnapshot?.visual, path: '/website-intelligence?filter=visual', icon: Globe },
            { title: 'Follow-ups due', count: metrics.follow_ups_due, path: '/follow-ups', icon: Clock },
          ].map(item => <button key={item.title} type="button" onClick={() => navigate(item.path)}>
            <item.icon size={17}/><span>{item.title}</span><b data-active={!!item.count}>{item.count ?? '—'}</b><ChevronRight size={16}/>
          </button>)}</div>
          {!auditsLoading && !auditSnapshot && <small>Audit history is unavailable.</small>}
          <button className="work-link" onClick={() => navigate('/email-drafts?review=new')}>Review new prospects <ArrowRight size={15}/></button>
        </section>
      </div>
      <section className="work-panel work-pipeline">
        <div><h2>Sales pipeline</h2><button className="work-link" onClick={() => navigate('/growth-center')}>Growth Center <ArrowRight size={14}/></button></div>
        {[[metrics.interested_prospects, 'Interested'], [metrics.meetings_booked,'Meetings booked'], [metrics.clients_won, 'Clients won']].map(([v,k]) =>
          <div key={k}><strong>{v}</strong><small>{k}</small></div>)}
      </section>
      <section className="work-panel work-heading">
        <div><h2>Website audits</h2>
          <p>{auditsLoading ? 'Loading reports…' : !auditSnapshot ? 'Reports unavailable' :
            <>{auditSnapshot.total} completed · {auditSnapshot.average == null ? 'No scores available' : auditSnapshot.average.toFixed(1) + '/100 average across up to 100 recent reports'}{auditSnapshot.latest && ' · Latest ' + format(new Date(auditSnapshot.latest),'d MMM yyyy')}</>}</p>
        </div>
        <button className="work-quiet" onClick={() => navigate('/website-intelligence')}>View audits <ArrowUpRight size={15}/></button>
      </section>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-800">{blacksite ? 'Operational Ledger' : 'Recent Activity'}</h2>
            <button type="button" onClick={() => navigate('/activity')} className="text-sm text-arlotech hover:underline">
              {blacksite ? 'OPEN LEDGER' : 'View all activity'}
            </button>
          </div>
          <ActivityFeed activity={activity || []} />
        </Card>

        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-800">{blacksite ? 'Recent Target Records' : 'Recent Prospects'}</h2>
            <button type="button" onClick={() => navigate('/prospects')} className="text-sm text-arlotech hover:underline">
              {blacksite ? 'OPEN REGISTRY' : 'View all'}
            </button>
          </div>
          <ProspectTable prospects={prospects || []} compact />
        </Card>
      </div>
    </div>
  )
}
