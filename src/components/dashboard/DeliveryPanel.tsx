import { mailbox, recipientIssue } from '@/lib/recipientReview'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Search, TriangleAlert } from 'lucide-react'
import { deliveryLabels, deliverySummary, type DeliveryState, type DeliveryRow } from '@/lib/workspaceStatus'

export type DeliveryCheck = { checked: number; updated: number; webhook: string; warning?: string }

export function DeliveryPanel({ rows, bounceReasons, onCheck, pending, result, error, asOf }: {
  bounceReasons?: Map<string, string>
  rows: DeliveryRow[]; onCheck: () => void; pending: boolean; result?: DeliveryCheck; error?: Error; asOf: number
}) {
  const [filter, setFilter] = useState<DeliveryState | 'all'>('all')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [page, setPage] = useState(0)
  const { counts, messages } = deliverySummary(rows)
  const bounced = messages.filter(m => m.outcome === 'bounced')
  const flagged = bounced.filter(m => !!recipientIssue(m.recipient_email)).length
  const bounceNote = (email?: string | null) => {
    const reason = bounceReasons?.get(mailbox(email))
    const issue = recipientIssue(email)
    const detail = reason && !/during delivery reconciliation/i.test(reason)
      ? 'Suppression reason · ' + reason : 'No detailed bounce reason recorded'
    return issue ? detail + ' · Address check · ' + issue : detail
  }
  const overdue = messages.filter(m => m.outcome === 'sent' && Date.parse(m.sent_at || '') <= asOf - 86400000).length
  const filtered = messages.filter(m => (filter === 'all' || m.outcome === filter) &&
    (m.recipient_email || '').toLowerCase().includes(query.toLowerCase().trim()))
  const pages = Math.max(1, Math.ceil(filtered.length / 8))
  const current = Math.min(page, pages - 1)
  const states = Object.keys(counts) as DeliveryState[]
  return <section className="work-panel delivery" aria-label="Delivery history">
    <div className="work-heading">
      <div><h2>Delivery history</h2><p>{messages.length} messages submitted · Check recent Resend events without sending email.</p></div>
      <button className="work-action" onClick={onCheck} disabled={pending || !messages.length}>
        <RefreshCw size={16} className={pending ? 'animate-spin' : ''}/>{pending ? 'Checking…' : 'Check delivery status'}
      </button>
    </div>
    <div className="delivery-meter" aria-hidden="true">
      {states.filter(key => counts[key]).map(key => <i key={key} data-outcome={key} style={{ flexGrow: counts[key] }}/>)}
    </div>
    <div className="delivery-key" aria-label="Filter submitted messages">
      {states.map(key => <button type="button" key={key} aria-pressed={expanded && filter === key}
        onClick={() => { setFilter(key); setPage(0); setQuery(''); setExpanded(true) }}>
        <span><i data-outcome={key}/>{deliveryLabels[key]}</span><strong>{counts[key]}</strong>
      </button>)}
    </div>
    {bounced.length > 0 && <div className="bounce-summary">
      <div><strong>{(100 * bounced.length / messages.length).toFixed(1)}% bounced</strong>
        <small>{bounced.length} of {messages.length} submitted · {flagged} with address flags</small>
      </div>
      <button type="button" className="work-link" onClick={() => {
        setFilter('bounced')
        setQuery('')
        setPage(0)
        setExpanded(true)
      }}>Review bounces <ArrowUpRight size={15}/></button>
    </div>}
    {overdue > 0 && <div className="work-notice"><TriangleAlert size={16}/><span>{overdue} {overdue === 1 ? 'message has' : 'messages have'} no confirmed outcome after 24 hours. An open alone does not confirm delivery.</span></div>}
    <div aria-live="polite">
      {error ? <div className="work-notice">{error.message}</div> : result && <div className="check-result" role="status">
        <CheckCircle2 size={17}/><span><b>{result.checked} matched · {result.updated} updated.</b> {result.webhook} {result.warning}</span>
      </div>}
    </div>
    <div className="work-heading mt-4">
      <button type="button" aria-expanded={expanded} className="work-link" onClick={() => {setExpanded(!expanded);setFilter('all');setPage(0);setQuery('')}}>
        {expanded ? 'Hide messages' : 'View messages'}<ChevronDown size={15} className={expanded ? 'rotate-180' : ''}/>
      </button>
      <small>Delivered means accepted by a mail server. Opens are tracked separately.</small>
    </div>
    {expanded && <div className="delivery-list">
      <div className="work-heading">
        <label className="work-search"><Search size={16}/><input type="search" placeholder="Find recipient" aria-label="Find recipient" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}/></label>
        <select aria-label="Delivery outcome" value={filter} onChange={e => { setFilter(e.target.value as DeliveryState | 'all'); setPage(0) }}>
          <option value="all">All outcomes</option>
          {states.map(key => <option key={key} value={key}>{deliveryLabels[key]}</option>)}
        </select>
      </div>
      {filtered.slice(current*8,current*8+8).map(m => <Link className="delivery-line" key={m.id} to={'/replies?messageId=' + encodeURIComponent(m.id)}>
        <strong>{m.recipient_email || 'Unknown recipient'}
          {m.outcome === 'bounced' && <span className="delivery-detail">{bounceNote(m.recipient_email)}</span>}
        </strong>
        <small>{m.sent_at && new Date(m.sent_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</small>
        <span><i data-outcome={m.outcome}/>{deliveryLabels[m.outcome]}</span><ArrowUpRight size={15}/>
      </Link>)}
      <div className="work-heading mt-3">
        <small>{filtered.length ? `${current*8+1}–${Math.min(current*8+8,filtered.length)} of ${filtered.length}` : 'No messages match this filter.'}</small>
        <div className="flex gap-2"><button className="work-quiet" aria-label="Previous messages" disabled={!current} onClick={() => setPage(current-1)}><ChevronLeft size={15}/></button>
          <button className="work-quiet" aria-label="Next messages" disabled={current + 1 >= pages} onClick={() => setPage(current+1)}><ChevronRight size={15}/></button></div>
      </div>
    </div>}
  </section>
}
