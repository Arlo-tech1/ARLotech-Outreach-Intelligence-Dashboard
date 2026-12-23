import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowUpRight, BadgeCheck, CalendarClock, Download, Gauge, MailCheck, ShieldAlert, Sparkles, Target, FileText, HandCoins } from 'lucide-react'
import jsPDF from 'jspdf'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { getCurrentUserId, supabase } from '@/lib/supabase'
import { loadPages } from '@/lib/pages'
import { pendingReplies, classifyReplyIntent, recommendNextOutreachAction, scoreProspectOpportunity, type ReplyIntent } from '@/lib/growthIntelligence'
import { loadArlotechLogoDataUrl } from '@/lib/brandAssets'
import { calculateReplyRate, isReplyEligibleOutboundStatus, type EmailMetricMessage } from '@/lib/emailMetrics'
import { currencyFractionDigits, formatProposalAmount as formatGlobalProposalAmount, isCurrencyCode, isMissingProposalPaymentsTableError } from '@/lib/proposalMetrics'
import { toast } from 'sonner'

type DeliveryCheck = { checked: number; updated: number; webhook: string; warning?: string }
type ProspectRow = { id: string; business_name: string; email: string | null; website: string | null; business_category: string | null; status: string; do_not_contact: boolean; created_at: string }
type AuditRow = { prospect_id: string | null; overall_score: number | null; performance_score: number | null; seo_score: number | null; accessibility_score: number | null; best_practices_score: number | null; created_at?: string | null }
type MessageRow = EmailMetricMessage & { id: string; sent_at: string | null; received_at: string | null; body: string | null }
type ProposalRow = { id: string; prospect_id: string; title: string; amount: number | null; currency: string; status: string; follow_up_at: string | null; sent_at: string | null; created_at: string }
type PaymentRow = { id: string; proposal_id: string; amount: number; received_at: string }

function proposalFileName(value: string) {
  return value.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'prospect'
}

function formatProposalAmount(amount: number, currency: string) {
  return formatGlobalProposalAmount(amount, currency)
}

function amountHasExcessPrecision(value: string, currency: string) {
  return (value.trim().split('.')[1]?.length ?? 0) > currencyFractionDigits(currency)
}

const replyIntentLabels: Record<ReplyIntent, string> = {
  opt_out: 'Possible opt-out',
  negative: 'No current interest',
  pricing: 'Pricing question',
  meeting: 'Meeting intent',
  positive: 'Positive interest',
  unclear: 'Needs review',
}

const replyIntentPriority: Record<ReplyIntent, number> = {
  opt_out: 0,
  pricing: 1,
  meeting: 1,
  positive: 2,
  negative: 3,
  unclear: 4,
}

function replyIntentClass(intent: ReplyIntent) {
  if (intent === 'opt_out' || intent === 'negative') return 'bg-rose-50 text-rose-800'
  if (intent === 'pricing' || intent === 'meeting' || intent === 'positive') return 'bg-emerald-50 text-emerald-800'
  return 'bg-slate-100 text-slate-700'
}

export function GrowthCenterPage() {
  const queryClient = useQueryClient()
  const [proposalProspect, setProposalProspect] = useState('')
  const [proposalService, setProposalService] = useState('Website design and development')
  const [proposalPrice, setProposalPrice] = useState('')
  const [proposalTimeline, setProposalTimeline] = useState('')
  const [proposalScope, setProposalScope] = useState('Responsive website design and development\nMobile-friendly layouts\nContact form and preferred messaging integration\nBasic on-page SEO setup\nLaunch support')
  const [proposalCurrency, setProposalCurrency] = useState('')
  const [proposalExclusions, setProposalExclusions] = useState('Paid third-party subscriptions, domain renewals and hosting fees unless explicitly included.')
  const [proposalMilestones, setProposalMilestones] = useState('Discovery and requirements\nDesign approval\nDevelopment and review\nTesting and handover')
  const [proposalPaymentTerms, setProposalPaymentTerms] = useState('To be agreed in writing before project commencement.')
  const [proposalValidity, setProposalValidity] = useState('14 days')
  const [proposalAssumptions, setProposalAssumptions] = useState('Client will provide required content, brand assets and timely feedback.')

  const checkDelivery = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke<DeliveryCheck>('reconcile-delivery', { body: {} })
      if (error || !data) throw new Error('Delivery check unavailable. Verify your session and Resend configuration.')
      return data
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: async () => {
      await Promise.all(['growth-center', '/email-messages', '/suppression-list', '/dashboard/metrics', '/analytics']
        .map(key => queryClient.invalidateQueries({ queryKey: [key] })))
    },
  })
  const { data: queryData, isLoading, error } = useQuery({
    queryKey: ['growth-center'],
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const [prospects, audits, messages, sequences, proposals, payments, excluded] = await Promise.all([
        loadPages<ProspectRow>((a, b) => supabase.from('prospects').select('id,business_name,email,website,business_category,status,do_not_contact,created_at').eq('user_id', userId).order('id').range(a, b)),
        loadPages<AuditRow>((a, b) => supabase.from('website_analyses').select('prospect_id,overall_score,performance_score,seo_score,accessibility_score,best_practices_score,created_at').eq('user_id', userId).eq('analysis_status', 'completed').order('id').range(a, b)),
        loadPages<MessageRow>((a, b) => supabase.from('email_messages').select('id,direction,status,thread_id,prospect_id,recipient_email,sender_email,sent_at,received_at,body').eq('user_id', userId).order('id').range(a, b)),
        supabase.from('follow_up_sequences').select('id,prospect_id,status,next_action_at').eq('user_id', userId),
        supabase.from('prospect_proposals').select('id,prospect_id,title,amount,currency,status,follow_up_at,sent_at,created_at').eq('user_id', userId),
        supabase.from('proposal_payments').select('id,proposal_id,amount,received_at').eq('user_id', userId),
        loadPages<{ normalized_email: string }>((a, b) => supabase.from('suppression_list')
          .select('normalized_email').eq('user_id', userId).order('id').range(a, b)),
      ])
      for (const result of [sequences, proposals]) if (result.error) throw result.error
      if (payments.error && !isMissingProposalPaymentsTableError(payments.error)) throw payments.error
      return {
        excluded: new Set(excluded.map(row => row.normalized_email.toLowerCase())),
        prospects,
        audits,
        messages,
        sequences: sequences.data || [],
        proposals: (proposals.data || []) as ProposalRow[],
        payments: (payments.data || []) as PaymentRow[],
        paymentTrackingAvailable: !payments.error,
        asOf: Date.now(),
      }
    },
  })
  const data = queryData as {
    excluded: Set<string>
    prospects: ProspectRow[]
    audits: AuditRow[]
    messages: MessageRow[]
    sequences: Array<{ id: string; prospect_id: string | null; status: string; next_action_at: string | null }>
    proposals: ProposalRow[]
    payments: PaymentRow[]
    paymentTrackingAvailable: boolean
    asOf: number
  } | undefined
  const saveProposalMutation = useMutation({
    mutationFn: async () => {
      const prospect = data?.prospects.find(p => p.id === proposalProspect)
      if (!prospect) throw new Error('Select a prospect before saving the proposal.')
      if (!proposalService.trim() || !proposalScope.trim()) throw new Error('Add a service and scope before saving the proposal.')
      if (!isCurrencyCode(proposalCurrency)) throw new Error('Enter a valid three-letter ISO currency code, such as USD, EUR, or CAD.')
      const amount = proposalPrice.trim() ? Number(proposalPrice) : null
      if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amountHasExcessPrecision(proposalPrice, proposalCurrency))) {
        throw new Error(`Enter a valid ${proposalCurrency.toUpperCase()} amount with no more than ${currencyFractionDigits(proposalCurrency)} decimal places.`)
      }
      const uid = await getCurrentUserId()
      const notes = [
        `Service: ${proposalService.trim()}`,
        `Timeline: ${proposalTimeline.trim()}`,
        `Milestones: ${proposalMilestones.trim()}`,
        `Payment terms: ${proposalPaymentTerms.trim()}`,
        `Exclusions: ${proposalExclusions.trim()}`,
        `Assumptions: ${proposalAssumptions.trim()}`,
        `Validity: ${proposalValidity.trim()}`,
      ].join('\n')
      const { error } = await supabase.from('prospect_proposals').insert({
        user_id: uid,
        prospect_id: prospect.id,
        title: `${proposalService.trim()} proposal`,
        scope_summary: proposalScope.trim(),
        amount,
        currency: proposalCurrency.trim().toUpperCase(),
        status: 'Draft',
        notes,
      })
      if (error) throw error
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['prospect-crm', proposalProspect, 'proposals'] })
      await queryClient.invalidateQueries({ queryKey: ['growth-center'] })
      toast.success('Proposal saved to the prospect relationship workspace')
    },
    onError: (error: Error) => toast.error(error.message || 'Could not save the proposal.'),
  })
  const auditByProspect = useMemo(() => new Map([...((data?.audits || []).filter(a => a.prospect_id))].sort((a,b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()).map(a => [a.prospect_id as string, a])), [data?.audits])
  const pending = pendingReplies(data?.messages || [])
  const hasConversation = new Set((data?.messages || []).filter(m => m.direction === 'inbound').map(m => m.prospect_id))
  const replyAddresses = new Set((data?.messages || []).filter(m => m.direction === 'inbound' && m.sender_email)
    .map(m => m.sender_email!.trim().toLowerCase()))
  const blockedAddresses = new Set(data?.excluded)
  for (const p of data?.prospects || []) {
    if ((p.do_not_contact || p.status === 'Do Not Contact') && p.email) blockedAddresses.add(p.email.trim().toLowerCase())
  }
  const excluded = (p: ProspectRow) => p.do_not_contact || p.status === 'Do Not Contact' || blockedAddresses.has(p.email?.trim().toLowerCase() || '')
  const inConversation = (p: ProspectRow) => hasConversation.has(p.id) || replyAddresses.has(p.email?.trim().toLowerCase() || '')
  const ranked = (data?.prospects || []).filter(p => !excluded(p) && !inConversation(p) && p.status !== 'Meeting Booked')
    .map(prospect => ({ prospect, ...scoreProspectOpportunity(prospect, auditByProspect.get(prospect.id)) }))
    .filter(x => x.eligible).sort((a, b) => b.score - a.score)
  const outboundSentStatuses = new Set(['sent', 'delivery_delayed', 'delivered', 'bounced', 'complained', 'suppressed', 'failed'])
  const sent = (data?.messages || []).filter(m => m.direction === 'outbound' && outboundSentStatuses.has(m.status?.toLowerCase() || '')).length
  const delivered = (data?.messages || []).filter(m => m.direction === 'outbound' && m.status?.toLowerCase() === 'delivered').length
  const deliveryDelayed = (data?.messages || []).filter(m => m.direction === 'outbound' && m.status?.toLowerCase() === 'delivery_delayed').length
  const bounced = (data?.messages || []).filter(m => m.direction === 'outbound' && ['bounced', 'failed'].includes(m.status?.toLowerCase() || '')).length
  const complained = (data?.messages || []).filter(m => m.direction === 'outbound' && m.status?.toLowerCase() === 'complained').length
  const suppressed = (data?.messages || []).filter(m => m.direction === 'outbound' && m.status?.toLowerCase() === 'suppressed').length
  const asOf = data?.asOf ?? 0
  const awaitingDeliveryEvent = (data?.messages || []).filter(message => message.direction === 'outbound'
    && message.status?.toLowerCase() === 'sent'
    && message.sent_at
    && Date.parse(message.sent_at) <= asOf - 24 * 60 * 60 * 1000
  ).length
  const replyRate = calculateReplyRate(data?.messages || [])
  const won = (data?.prospects || []).filter(p => p.status === 'Won').length
  const pipelineStages = ['New', 'Ready for Outreach', 'Contacted', 'Replied', 'Interested', 'Meeting Booked', 'Won'].map(status => ({ status, count: (data?.prospects || []).filter(p => p.status === status).length }))
  const meetings = (data?.prospects || []).filter(p => p.status === 'Meeting Booked').length
  const interested = (data?.prospects || []).filter(p => p.status === 'Interested').length
  const due = (data?.sequences || []).filter((s: {status: string; next_action_at: string | null}) => s.status === 'Active' && s.next_action_at && Date.parse(s.next_action_at) <= (data?.asOf ?? 0)).length
  const proposalRows = data?.proposals || []
  const sentProposals = proposalRows.filter(proposal => proposal.status === 'Sent')
  const acceptedProposals = proposalRows.filter(proposal => proposal.status === 'Accepted')
  const decidedProposals = proposalRows.filter(proposal => ['Accepted', 'Declined'].includes(proposal.status))
  const proposalAcceptanceRate = decidedProposals.length ? Math.round(acceptedProposals.length / decidedProposals.length * 100) : null
  const sumByCurrency = (proposals: ProposalRow[]) => {
    const totals = new Map<string, number>()
    for (const proposal of proposals) {
      if (proposal.amount === null) continue
      const currency = proposal.currency.toUpperCase()
      totals.set(currency, (totals.get(currency) || 0) + Number(proposal.amount))
    }
    return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
  }
  const openProposalValues = sumByCurrency(sentProposals)
  const acceptedProposalValues = sumByCurrency(acceptedProposals)
  const proposalById = new Map(proposalRows.map(proposal => [proposal.id, proposal]))
  const receivedByCurrency = new Map<string, number>()
  const paidProspectIds = new Set<string>()
  for (const payment of data?.payments || []) {
    const proposal = proposalById.get(payment.proposal_id)
    if (!proposal) continue
    const currency = proposal.currency.toUpperCase()
    receivedByCurrency.set(currency, (receivedByCurrency.get(currency) || 0) + Number(payment.amount))
    paidProspectIds.add(proposal.prospect_id)
  }
  const recordedPaymentValues = [...receivedByCurrency.entries()].sort(([a], [b]) => a.localeCompare(b))
  const messagesByProspect = new Map<string, Partial<Record<'inbound' | 'outbound', MessageRow>>>()
  const outboundProspectIds = new Set<string>()
  const repliedProspectIds = new Set<string>()
  for (const message of data?.messages || []) {
    if (!message.prospect_id) continue
    if (message.direction === 'outbound' && isReplyEligibleOutboundStatus(message.status)) outboundProspectIds.add(message.prospect_id)
    if (message.direction === 'inbound') repliedProspectIds.add(message.prospect_id)
    if (message.direction !== 'inbound' && message.direction !== 'outbound') continue
    const byDirection = messagesByProspect.get(message.prospect_id) || {}
    const existing = byDirection[message.direction]
    const currentTime = Date.parse((message.direction === 'inbound' ? message.received_at : message.sent_at) || '') || 0
    const existingTime = existing ? Date.parse((message.direction === 'inbound' ? existing.received_at : existing.sent_at) || '') || 0 : -1
    if (!existing || currentTime >= existingTime) byDirection[message.direction] = message
    messagesByProspect.set(message.prospect_id, byDirection)
  }
  const latestMessageFor = (id: string, direction: 'inbound' | 'outbound') => messagesByProspect.get(id)?.[direction]
  const linkedProspects = (data?.prospects || []).filter(prospect => outboundProspectIds.has(prospect.id))
  const repliedProspects = linkedProspects.filter(prospect => repliedProspectIds.has(prospect.id))
  const conversationRecommendations = (data?.prospects || [])
    .filter(p => !excluded(p) && (!inConversation(p) || pending.has(p.id)))
    .map(prospect => {
    const inbound = pending.get(prospect.id)
    const outbound = latestMessageFor(prospect.id, 'outbound')
    return {
      prospect,
      latestInboundMessageId: inbound?.id,
      replyIntent: inbound ? classifyReplyIntent(inbound.body) : null,
      ...recommendNextOutreachAction({
        status: prospect.status,
        do_not_contact: prospect.do_not_contact,
        latestInbound: inbound?.body,
        latestOutboundAt: outbound?.sent_at,
        bounced: ['bounced', 'failed'].includes(outbound?.status?.toLowerCase() || ''),
        complained: outbound?.status?.toLowerCase() === 'complained',
      }),
    }
  })
  const buyerIntentProspectIds = new Set(repliedProspects.filter(p =>
    ['pricing', 'meeting', 'positive'].includes(classifyReplyIntent(latestMessageFor(p.id, 'inbound')?.body))
  ).map(p => p.id))
  const followUpRecommendations = conversationRecommendations
    .filter(item => item.latestInboundMessageId || item.safeToDraft || item.action === 'Stop outreach' || item.action === 'Pause and investigate')
    .toSorted((a, b) => (a.replyIntent ? replyIntentPriority[a.replyIntent] : 5) - (b.replyIntent ? replyIntentPriority[b.replyIntent] : 5))
    .slice(0, 8)
  const prospectById = new Map((data?.prospects || []).map(prospect => [prospect.id, prospect]))
  const proposalFollowUpBlockedIds = new Set(conversationRecommendations
    .filter(item => item.latestInboundMessageId || ['Stop outreach', 'Pause and investigate', 'Prepare for the meeting'].includes(item.action))
    .map(item => item.prospect.id))
  for (const prospect of data?.prospects || []) {
    if (excluded(prospect) || inConversation(prospect)) proposalFollowUpBlockedIds.add(prospect.id)
  }
  const dueProposalActions = sentProposals
    .filter(proposal => proposal.follow_up_at && Date.parse(proposal.follow_up_at) <= (data?.asOf ?? 0)
      && !proposalFollowUpBlockedIds.has(proposal.prospect_id))
    .flatMap(proposal => {
      const prospect = prospectById.get(proposal.prospect_id)
      return prospect && !prospect.do_not_contact
        ? [{ key: `proposal-${proposal.id}`, prospect, title: 'Follow up on proposal', detail: proposal.title, href: `/prospects/${proposal.prospect_id}` }]
        : []
    })
  const dueSequenceActions = (data?.sequences || [])
    .filter(sequence => sequence.status === 'Active' && sequence.next_action_at && Date.parse(sequence.next_action_at) <= (data?.asOf ?? 0)
      && (!sequence.prospect_id || !proposalFollowUpBlockedIds.has(sequence.prospect_id)))
    .map(sequence => ({ key: `sequence-${sequence.id}`, prospect: sequence.prospect_id ? prospectById.get(sequence.prospect_id) : undefined, title: 'Complete scheduled follow-up', detail: sequence.prospect_id ? 'A prospect follow-up is due' : 'A campaign reminder is due', href: sequence.prospect_id ? `/prospects/${sequence.prospect_id}` : '/follow-ups' }))
  const replyActions = followUpRecommendations
    .filter(item => item.latestInboundMessageId)
    .map(item => ({ key: `reply-${item.prospect.id}`, prospect: item.prospect, title: item.action, detail: item.reason, href: `/replies?messageId=${encodeURIComponent(item.latestInboundMessageId!)}` }))
  const priorityActions = ranked
    .slice(0, 6)
    .map(({ prospect, score, recommendation }) => ({
      key: `priority-${prospect.id}`,
      prospect,
      title: 'Review top-ranked prospect',
      detail: `${score}/100 priority · ${recommendation}`,
      href: prospect.email?.trim() && prospect.website?.trim() ? `/email-drafts?prospectId=${encodeURIComponent(prospect.id)}` : `/prospects/${prospect.id}`,
    }))
  const seenActionProspects = new Set<string>()
  const dailyActions = [...replyActions, ...dueProposalActions, ...dueSequenceActions, ...priorityActions]
    .filter(action => {
      if (!action.prospect) return action.href === '/follow-ups'
      if (seenActionProspects.has(action.prospect.id)) return false
      seenActionProspects.add(action.prospect.id)
      return true
    })
    .slice(0, 6)

  const exportProposal = async () => {
    const prospect = data?.prospects.find(p => p.id === proposalProspect)
    if (!prospect || !proposalPrice.trim() || !proposalTimeline.trim() || !proposalScope.trim() || !isCurrencyCode(proposalCurrency)) {
      toast.error('Select a prospect and complete the price, currency, timeline, and scope before exporting.')
      return
    }
    const priceAmount = Number(proposalPrice)
    if (!Number.isFinite(priceAmount) || priceAmount < 0 || amountHasExcessPrecision(proposalPrice, proposalCurrency)) {
      toast.error(`Enter a valid ${proposalCurrency.toUpperCase()} amount with no more than ${currencyFractionDigits(proposalCurrency)} decimal places.`)
      return
    }
    let logo: string
    try {
      logo = await loadArlotechLogoDataUrl()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load the Arlotech logo for this PDF.')
      return
    }

    const pdf = new jsPDF({ compress: true })
    pdf.setFillColor(8, 25, 53)
    pdf.rect(0, 0, 210, 42, 'F')
    pdf.setFillColor(255, 255, 255)
    pdf.roundedRect(14, 6, 30, 30, 3, 3, 'F')
    pdf.addImage(logo, 'PNG', 16, 8, 26, 26, undefined, 'FAST')
    pdf.setTextColor(255, 255, 255)
    pdf.setFont('helvetica', 'bold')
    pdf.setFontSize(16)
    pdf.text('ARLOTECH DIGITAL SOLUTIONS', 52, 18)
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(9)
    pdf.text('PROJECT PROPOSAL', 52, 28)
    pdf.setTextColor(25, 35, 50)
    pdf.setFont('helvetica', 'bold')
    pdf.setFontSize(20)
    pdf.text('Website Project Proposal', 16, 61)
    let y = 74
    const ensureRoom = (height: number) => {
      if (y + height <= 272) return
      pdf.addPage()
      y = 22
    }
    const section = (title: string, text: string) => {
      if (!text.trim()) return
      ensureRoom(15)
      pdf.setFont('helvetica', 'bold')
      pdf.setFontSize(11)
      pdf.setTextColor(8, 25, 53)
      pdf.text(title, 16, y)
      y += 7
      pdf.setFont('helvetica', 'normal')
      pdf.setFontSize(10)
      pdf.setTextColor(45, 55, 65)
      for (const line of pdf.splitTextToSize(text.trim(), 175)) {
        ensureRoom(5)
        pdf.text(line, 16, y)
        y += 5
      }
      y += 6
    }
    section('Prepared for', [prospect.business_name, prospect.email].filter(Boolean).join('\n'))
    section('Proposed service', proposalService)
    section('Scope of work', proposalScope)
    section('Estimated timeline', proposalTimeline)
    const digits = currencyFractionDigits(proposalCurrency)
    const amount = priceAmount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    section('Proposed investment', proposalCurrency.trim().toUpperCase() + ' ' + amount)
    section('Project milestones', proposalMilestones)
    section('Payment terms', proposalPaymentTerms)
    section('Exclusions', proposalExclusions)
    section('Assumptions', proposalAssumptions)
    section('Validity', proposalValidity)
    section('Acceptance', 'By accepting this proposal, both parties agree to confirm the final scope, price, schedule and terms in a separate written agreement.')
    const pages = pdf.getNumberOfPages()
    for (let page = 1; page <= pages; page++) { pdf.setPage(page); pdf.setFontSize(8); pdf.setTextColor(120, 130, 140); pdf.text(`Arlotech Digital Solutions  •  ${page}/${pages}`, 16, 286) }
    pdf.save(`Arlotech-Proposal-${proposalFileName(prospect.business_name)}.pdf`)
    toast.success('Proposal PDF exported')
  }

  if (isLoading) return <div className="space-y-4"><div className="h-8 w-48 animate-pulse rounded bg-slate-200"/><div className="h-40 animate-pulse rounded bg-slate-100"/></div>
  if (error) return <p className="py-10 text-sm text-red-600">Could not load Growth Center: {(error as Error).message}</p>

  return <div className="space-y-6">
    <div><div className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-amber-500"/><h1 className="text-2xl font-bold text-slate-800">Growth Center</h1></div><p className="mt-1 text-sm text-slate-500">Turn prospect research and outreach activity into a clearer client-acquisition workflow.</p></div>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      {[{label:'Interested prospects',value:interested,icon:Target},{label:'Meetings booked',value:meetings,icon:BadgeCheck},{label:'Clients won',value:won,icon:ArrowUpRight},{label:'Clients with payments',value:data?.paymentTrackingAvailable ? paidProspectIds.size : '—',icon:HandCoins},{label:'Reply rate',value:`${replyRate}%`,icon:MailCheck}].map(item=><Card key={item.label} className="p-5"><div className="flex items-center justify-between"><div><p className="text-2xl font-bold text-slate-800">{item.value}</p><p className="mt-1 text-sm text-slate-500">{item.label}</p></div><item.icon className="h-5 w-5 text-slate-400"/></div></Card>)}
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <Card className="p-5"><div className="mb-4 flex items-center gap-2"><CalendarClock className="h-5 w-5 text-arlotech"/><div><h2 className="font-semibold text-slate-800">Today’s client moves</h2><p className="text-xs text-slate-500">Replies and proposal follow-ups first, then scheduled tasks.</p></div></div><div className="space-y-2">{dailyActions.map(action=><Link key={action.key} to={action.href} className="flex min-h-14 items-center justify-between gap-3 rounded-lg border border-slate-100 p-3 hover:border-arlotech/40 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arlotech"><div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-800">{action.prospect?.business_name || 'Campaign follow-up'}</p><p className="mt-0.5 text-xs text-slate-500">{action.title} · {action.detail}</p></div><ArrowUpRight className="h-4 w-4 shrink-0 text-slate-400"/></Link>)}{dailyActions.length===0&&<div className="rounded-lg bg-slate-50 p-4"><p className="text-sm font-medium text-slate-800">No overdue reply or proposal actions.</p><p className="mt-1 text-xs text-slate-500">Review the priority list below and choose one prospect for a relevant next step.</p></div>}</div></Card>
      <Card className="p-5"><div className="mb-4 flex items-center gap-2"><HandCoins className="h-5 w-5 text-emerald-600"/><div><h2 className="font-semibold text-slate-800">Proposal pipeline</h2><p className="text-xs text-slate-500">Track open offers and accepted scope by currency. Accepted values are not cash collected.</p></div></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><div className="rounded-lg bg-slate-50 p-3"><p className="text-2xl font-bold text-slate-800">{sentProposals.length}</p><p className="text-xs text-slate-500">Awaiting a decision</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-2xl font-bold text-slate-800">{acceptedProposals.length}</p><p className="text-xs text-slate-500">Accepted proposals</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-2xl font-bold text-slate-800">{proposalAcceptanceRate === null ? '—' : `${proposalAcceptanceRate}%`}</p><p className="text-xs text-slate-500">Acceptance of decided proposals</p></div><div className="rounded-lg bg-slate-50 p-3"><p className="text-2xl font-bold text-slate-800">{proposalRows.filter(proposal=>proposal.status==='Draft').length}</p><p className="text-xs text-slate-500">Drafts to finish</p></div></div><div className="mt-4 grid gap-4 sm:grid-cols-2"><div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Open proposal value</p>{openProposalValues.length ? openProposalValues.map(([currency,amount])=><p key={currency} className="text-sm font-semibold text-slate-800">{formatProposalAmount(amount,currency)}</p>) : <p className="text-sm text-slate-500">No priced proposals awaiting a decision.</p>}</div><div><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Accepted proposal value</p>{acceptedProposalValues.length ? acceptedProposalValues.map(([currency,amount])=><p key={currency} className="text-sm font-semibold text-slate-800">{formatProposalAmount(amount,currency)}</p>) : <p className="text-sm text-slate-500">No accepted proposal value recorded.</p>}</div></div><p className="mt-3 text-[11px] text-slate-400">Acceptance rate excludes drafts, sent offers, and expired proposals; currencies are never combined.</p></Card>
    </div>
    <Card className="p-5"><div className="mb-3 flex items-center gap-2"><HandCoins className="h-5 w-5 text-emerald-600"/><div><h2 className="font-semibold text-slate-800">Payments recorded</h2><p className="text-xs text-slate-500">Manual receipt entries linked to accepted proposals; amounts stay grouped by currency.</p></div></div>{data?.paymentTrackingAvailable ? <><div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">{recordedPaymentValues.length ? recordedPaymentValues.map(([currency,amount])=><p key={currency} className="font-semibold text-slate-800">{formatProposalAmount(amount,currency)}</p>) : <p className="text-slate-500">No payments recorded yet.</p>}</div><p className="mt-3 text-[11px] text-slate-400">{data.payments.length} payment records | {paidProspectIds.size} clients with a recorded payment. These entries are not verified against a payment provider.</p></> : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Apply the pending Supabase migrations to enable payment tracking. No payment totals are available yet.</p>}</Card>
    <Card className="p-5"><div className="mb-4"><h2 className="font-semibold text-slate-800">Client acquisition pipeline</h2><p className="text-xs text-slate-500">Prospect counts by current CRM status; stages are not assumed to be unique conversion cohorts.</p></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">{pipelineStages.map(stage=><div key={stage.status} className="rounded-lg bg-slate-50 p-3"><p className="text-2xl font-bold text-slate-800">{stage.count}</p><p className="mt-1 text-xs text-slate-500">{stage.status}</p></div>)}</div></Card>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[{ label: 'Prospects emailed', value: linkedProspects.length }, { label: 'Prospects with recorded reply', value: repliedProspects.length }, { label: 'Prospect reply rate', value: `${linkedProspects.length ? Math.round(repliedProspects.length / linkedProspects.length * 100) : 0}%` }, { label: 'Buyer-intent replies', value: buyerIntentProspectIds.size }].map(item => <Card key={item.label} className="p-4"><p className="text-xl font-bold text-slate-800">{item.value}</p><p className="mt-1 text-xs text-slate-500">{item.label}</p><p className="mt-1 text-[11px] text-slate-400">All-time unique prospects; only sent, delayed, or delivered emails qualify.</p></Card>)}
    </div>
    <Card className="p-5">
      <div className="mb-4"><h2 className="font-semibold text-slate-800">Reply triage and follow-up</h2><p className="text-xs text-slate-500">Keyword signals surface pricing questions, meeting intent, positive interest and possible opt-outs. Read the message before acting; nothing is sent automatically.</p></div>
      <div className="grid gap-3 md:grid-cols-2">
        {followUpRecommendations.map(item => <div key={item.prospect.id} className="rounded-lg border border-slate-100 p-3">
          <div className="flex items-center justify-between gap-2">
            {item.latestInboundMessageId ? <Link to={`/replies?messageId=${encodeURIComponent(item.latestInboundMessageId)}`} className="rounded text-sm font-semibold text-arlotech hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arlotech" aria-label={`Open the latest reply from ${item.prospect.business_name}`}>{item.prospect.business_name}</Link> : item.safeToDraft && item.prospect.email?.trim() && item.prospect.website?.trim() ? <Link to={`/email-drafts?prospectId=${encodeURIComponent(item.prospect.id)}`} className="rounded text-sm font-semibold text-arlotech hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arlotech" aria-label={`Prepare an email draft for ${item.prospect.business_name}`}>{item.prospect.business_name}</Link> : <p className="text-sm font-semibold text-slate-800">{item.prospect.business_name}</p>}
            <span className={`rounded-full px-2 py-1 text-[11px] ${item.replyIntent === 'opt_out' || item.replyIntent === 'negative' ? 'bg-rose-50 text-rose-800' : item.safeToDraft ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{item.action}</span>
          </div>
          {item.replyIntent && <p className="mt-2"><span className={`inline-flex rounded-full px-2 py-1 text-[11px] font-medium ${replyIntentClass(item.replyIntent)}`}>{replyIntentLabels[item.replyIntent]}</span></p>}
          <p className="mt-1 text-xs text-slate-500">{item.reason}</p>
          {item.safeToDraft && !item.prospect.email?.trim() && <p className="mt-2 text-xs text-amber-700">No email address is recorded, so this prospect is not available in Email Drafts.</p>}
        </div>)}
        {followUpRecommendations.length === 0 && <p className="text-sm text-slate-500">No follow-up recommendations from the available linked history.</p>}
      </div>
    </Card>
    <section aria-label="Delivery history" className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-slate-800">Delivery history</h2>
          <p className="text-sm text-slate-600">Compare saved messages with recent Resend events. No email will be sent.</p>
        </div>
        <Button disabled={checkDelivery.isPending} onClick={() => checkDelivery.mutate()}>
          {checkDelivery.isPending ? 'Checking…' : 'Check delivery status'}
        </Button>
      </div>
      {awaitingDeliveryEvent > 0 && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
        {awaitingDeliveryEvent} outbound {awaitingDeliveryEvent === 1 ? 'message has' : 'messages have'} no delivery outcome after 24 hours.
        {' '}<a href="https://resend.com/webhooks" target="_blank" rel="noreferrer" className="underline">Review webhook settings</a>
      </p>}
      {checkDelivery.data && <div className="text-sm text-slate-700" role="status">
        <p>{checkDelivery.data.checked} matched · {checkDelivery.data.updated} updated. {checkDelivery.data.webhook}</p>
        {checkDelivery.data.warning && <p className="mt-1 text-amber-800">{checkDelivery.data.warning}</p>}
      </div>}
    </section>
    <div className="grid gap-5 xl:grid-cols-2">
      <Card className="p-5"><div className="mb-4 flex items-center gap-2"><Gauge className="h-5 w-5 text-amber-500"/><div><h2 className="font-semibold text-slate-800">Smart prospect priority</h2><p className="text-xs text-slate-500">Rule-based ranking from your saved prospect and audit data.</p></div></div>
        <div className="space-y-3">{ranked.slice(0,8).map(({prospect,score,factors,recommendation})=><div key={prospect.id} className="rounded-lg border border-slate-100 p-3"><div className="flex items-center justify-between gap-3"><div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-800">{prospect.business_name}</p><p className="mt-1 text-xs text-slate-500">{recommendation}</p><p className="mt-1 text-[11px] text-slate-400">{factors.join(' · ')}</p></div><span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${score>=75?'bg-green-100 text-green-700':score>=55?'bg-amber-100 text-amber-700':'bg-slate-100 text-slate-600'}`}>{score}/100</span></div></div>)}{ranked.length===0&&<p className="text-sm text-slate-500">Add prospects to see prioritized opportunities.</p>}</div>
        <p className="mt-3 text-xs text-slate-400">Priority is a heuristic, not a prediction of purchase intent. Review each prospect before contacting them.</p>
      </Card>
      <Card className="p-5"><div className="mb-4 flex items-center gap-2"><ShieldAlert className="h-5 w-5 text-amber-500"/><div><h2 className="font-semibold text-slate-800">Deliverability & sending safety</h2><p className="text-xs text-slate-500">Provider events update these counts when subscribed in Resend.</p></div></div>
        <div className="space-y-3 text-sm"><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Messages submitted</span><strong>{sent}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Delivered to recipient mail servers</span><strong>{delivered}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Delivery delayed</span><strong>{deliveryDelayed}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Bounced / failed</span><strong>{bounced}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Spam complaints</span><strong>{complained}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Provider-suppressed</span><strong>{suppressed}</strong></div><div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-slate-600">Follow-ups currently due</span><strong>{due}</strong></div><div className="rounded-lg bg-amber-50 p-3 text-amber-900"><p className="font-semibold">SPF / DKIM / DMARC: Unknown</p><p className="mt-1 text-xs leading-5">No authoritative DNS or mailbox reputation integration is configured in this build. These checks remain Unknown until a trusted server-side verifier or provider event confirms them.</p></div><div className="rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">A delivery event means the recipient’s mail server accepted the message; it does not confirm Inbox or Primary tab placement. Pause sending after complaints, suppress unsubscribes and do-not-contact records, and verify addresses. Opens are not treated as reliable intent signals.</div></div>
      </Card>
    </div>
    <Card className="p-5"><div className="mb-4 flex items-center gap-2"><FileText className="h-5 w-5 text-arlotech"/><div><h2 className="font-semibold text-slate-800">Proposal & quotation builder</h2><p className="text-xs text-slate-500">Create a client-specific PDF proposal using confirmed details. Nothing is sent automatically.</p></div></div>
      <div className="grid gap-4 md:grid-cols-2"><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Prospect</span><select value={proposalProspect} onChange={e=>setProposalProspect(e.target.value)} className="w-full rounded-md border border-slate-300 bg-white px-3 py-2"><option value="">Select a prospect</option>{(data?.prospects||[]).filter(p=>!p.do_not_contact).map(p=><option key={p.id} value={p.id}>{p.business_name}</option>)}</select></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Service</span><input value={proposalService} onChange={e=>setProposalService(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Proposed price (confirmed amount)</span><input type="number" min="0" step={10 ** -currencyFractionDigits(proposalCurrency)} value={proposalPrice} onChange={e=>setProposalPrice(e.target.value)} placeholder="Enter amount" className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">ISO currency code</span><input value={proposalCurrency} onChange={e=>setProposalCurrency(e.target.value.toUpperCase().slice(0, 3))} maxLength={3} placeholder="USD, EUR, CAD" className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Estimated timeline</span><input value={proposalTimeline} onChange={e=>setProposalTimeline(e.target.value)} placeholder="e.g. 2–3 weeks after kickoff" className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm md:col-span-2"><span className="mb-1 block font-medium text-slate-700">Scope and deliverables</span><textarea rows={5} value={proposalScope} onChange={e=>setProposalScope(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Milestones</span><textarea rows={3} value={proposalMilestones} onChange={e=>setProposalMilestones(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Payment terms</span><textarea rows={3} value={proposalPaymentTerms} onChange={e=>setProposalPaymentTerms(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Exclusions</span><textarea rows={3} value={proposalExclusions} onChange={e=>setProposalExclusions(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Assumptions</span><textarea rows={3} value={proposalAssumptions} onChange={e=>setProposalAssumptions(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label><label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">Proposal validity</span><input value={proposalValidity} onChange={e=>setProposalValidity(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2"/></label></div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-slate-400">Review pricing, scope, payment terms and legal terms before sharing. Save a draft to the prospect record before exporting or sharing.</p><div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => saveProposalMutation.mutate()} disabled={saveProposalMutation.isPending || !proposalProspect || !proposalService.trim() || !proposalScope.trim() || !isCurrencyCode(proposalCurrency)}>{saveProposalMutation.isPending ? 'Saving…' : 'Save proposal draft'}</Button><Button onClick={exportProposal} disabled={!proposalProspect||!proposalPrice.trim()||!isCurrencyCode(proposalCurrency)||!proposalTimeline.trim()||!proposalScope.trim()}><Download className="mr-2 h-4 w-4"/>Export proposal PDF</Button></div></div>
    </Card>
  </div>
}
