import { useState, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { latestReports, retryKind, auditIssue, type AuditSummary } from '@/lib/workspaceStatus'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { getCurrentUserId, supabase } from '@/lib/supabase'
import { analyzeWebsite, retryVisualReview } from '@/lib/websiteAnalysis'
import { exportWebsiteAnalysisPdf } from '@/lib/exportPdf'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Globe, Loader2, Search, X, Download, Copy, RotateCw } from 'lucide-react'
import { useAccessibleDialog } from '@/hooks/useAccessibleDialog'
import { VisualReviewPanel } from '@/components/website-intelligence/VisualReviewPanel'
import { ensureWebsiteProspect } from '@/lib/websiteProspects'
import { auditFindingTitle, auditFindingWhy, auditFindingRecommendation, clientFriendlyAuditText } from '@/lib/auditReportLanguage'
import {
  calculateUnifiedWebsiteScore,
  lighthouseCategoryLabel,
  rateCategoryScore,
  rateLighthouseFinding,
  unifiedScoreCategories,
  UNIFIED_WEBSITE_SCORE_VERSION,
  UNIFIED_WEBSITE_SCORE_WEIGHTS,
} from '@/lib/websiteAudit'

function websiteScoreDisplay(analysis: any) {
  const unified = analysis?.analysis_details?.unified_score
  if (unified?.version === UNIFIED_WEBSITE_SCORE_VERSION) {
    const calculated = calculateUnifiedWebsiteScore(unifiedScoreCategories(
      analysis.category_scores,
      analysis.analysis_details?.visual_audit?.visual_score,
    ))
    return {
      ...calculated,
      score: calculated.score,
      isUnified: true,
      label: calculated.provisional ? 'Provisional website score' : 'Overall website score',
    }
  }
  return {
    score: typeof analysis?.overall_score === 'number' ? analysis.overall_score : null,
    provisional: false,
    interpretation: null,
    isUnified: false,
    label: analysis?.analysis_details?.technical_score?.methodology
      ? 'Earlier technical score'
      : 'Earlier saved score (calculation unverified)',
  }
}

function WebsiteScoreBreakdown({ analysis }: { analysis: any }) {
  const score = websiteScoreDisplay(analysis)
  if (!score.isUnified || !('breakdown' in score)) return null

  const labels: Record<keyof typeof UNIFIED_WEBSITE_SCORE_WEIGHTS, string> = {
    visual_design: 'Visual Design',
    performance: 'Performance',
    seo: 'SEO',
    accessibility: 'Accessibility',
    'best-practices': 'Best Practices',
  }

  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <h3 className="text-sm font-semibold text-slate-700">Unified score breakdown</h3>
      {score.interpretation && <p className="mt-1 text-xs font-medium text-slate-700">{score.interpretation}</p>}
      <p className="mt-1 text-xs text-slate-500">
        {score.provisional
          ? `Provisional: missing categories are excluded and available weights are normalized. Unavailable: ${score.unavailable_categories.join(', ')}.`
          : 'Each category is normalized to a 0–100 scale and contributes according to its weight.'}
      </p>
      <div className="mt-2 space-y-1">
        {(Object.keys(UNIFIED_WEBSITE_SCORE_WEIGHTS) as Array<keyof typeof UNIFIED_WEBSITE_SCORE_WEIGHTS>).map((category) => {
          const item = score.breakdown[category]
          return (
            <div key={category} className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-600">
              <span>{labels[category]}: {item.score === null ? 'Unavailable' : `${item.score}/100`}</span>
              <span>
                {item.score === null ? 'Not included' : `${item.configured_weight_percent}% weight${score.provisional ? ` (${item.applied_weight_percent.toFixed(1)}% applied)` : ''} · ${item.weighted_contribution?.toFixed(2)} points`}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function WebsiteIntelligencePage() {
  const queryClient = useQueryClient()
  const [url, setUrl] = useState('')
  const [analysisSearch, setAnalysisSearch] = useState('')
  const [params, setParams] = useSearchParams()
  const filter = params.get('filter') || 'latest'
  const [limit, setLimit] = useState(15)
  const [progress, setProgress] = useState<{ current: number; total: number; site: string } | null>(null)
  const [feedback, setFeedback] = useState<{ site: string; message: string; ok: boolean }[]>([])
  const stop = useRef(false)
  const [lastResult, setLastResult] = useState<any>(null)
  const [selected, setSelected] = useState<any>(null)
  const selectedDialogRef = useAccessibleDialog<HTMLDivElement>(!!selected, () => setSelected(null))

  const { data: analyses, isLoading, error: historyError, refetch, isFetching } = useQuery({
    queryKey: ['/website-analyses'],
    retry: 1,
    queryFn: async () => {
      const userId = await getCurrentUserId()
      const pageSize = 500
      const allAnalyses = []
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from('website_analyses')
          .select('*, prospect:prospects(business_name, business_name_verified)')
          .eq('user_id', userId)
          .order('analyzed_at', { ascending: false, nullsFirst: false })
          .order('id', { ascending: false })
          .range(from, from + pageSize - 1)
        if (error) throw error
        allAnalyses.push(...data)
        if (data.length < pageSize) break
      }
      return allAnalyses
    },
  })

  const mutation = useMutation({
    mutationFn: async (input: { url: string; prospectId?: string | null; reanalyze?: boolean }) => {
      const prospect = await ensureWebsiteProspect(input.url, input.prospectId)
      try {
        const result = await analyzeWebsite(input.url, prospect.id, true)
        return { ...result, prospectCreated: prospect.created }
      } catch (error) {
        if (prospect.created) {
          const detail = error instanceof Error ? error.message : 'Unknown analysis error.'
          throw new Error(`The prospect was added, but website analysis failed: ${detail}`)
        }
        throw error
      }
    },
    onSuccess: (result: any, input: { url: string; prospectId?: string | null; reanalyze?: boolean }) => {
      if (input.reanalyze) setSelected(result.record)
      else setUrl('')
      setLastResult(result)
      void queryClient.invalidateQueries({ queryKey: ['/website-analyses'] })
      void queryClient.invalidateQueries({ queryKey: ['/prospects'] })
      void queryClient.invalidateQueries({ queryKey: ['/dashboard/audit-snapshot'] })
      void queryClient.invalidateQueries({ queryKey: ['growth-center'] })
      toast.success(input.reanalyze
        ? 'Website analysis refreshed'
        : result.prospectCreated
          ? 'Analysis complete and prospect added'
          : 'Analysis complete and linked to existing prospect')
      if (result.detectedBusinessCategory) {
        toast.success(`Website category detected and saved: ${result.detectedBusinessCategory}`)
      }
      if (result.categoryUpdateError) {
        toast.warning(`Website analysis completed, but the detected business category could not be saved: ${result.categoryUpdateError}`)
      }
      if (result.contactUpdateError) {
        toast.warning(`Website analysis completed, but prospect contact details could not be updated: ${result.contactUpdateError}`)
      }
    },
    onError: (err: any) => {
      toast.error(err?.message || 'Analysis failed')
    },
  })

  const handleAnalyze = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!url.trim()) return
    let target = url.trim()
    if (!/^https?:\/\//i.test(target)) target = 'https://' + target
    mutation.mutate({ url: target })
  }

  const handleCopyReport = (analysis: any) => {
    navigator.clipboard.writeText(JSON.stringify(analysis, null, 2)).then(() => toast.success('Report copied'))
  }
  const handleDownloadReport = async (analysis: any) => {
    try {
      await exportWebsiteAnalysisPdf(analysis)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not download the website report.')
      return
    }
    toast.success('Website report downloaded')
  }
  const selectedFindings: any[] = Array.isArray(selected?.findings) ? selected.findings : []
  const selectedProblemFindings = selectedFindings.filter((finding) => rateLighthouseFinding(finding) !== 'Good')
  const selectedPositiveObservations = [
    ...(Array.isArray(selected?.positive_observations) ? selected.positive_observations : []),
    ...selectedFindings
      .filter((finding) => rateLighthouseFinding(finding) === 'Good')
      .map((finding) => ({
        id: `positive-metric-${finding.audit_id || finding.id}`,
        title: `${auditFindingTitle(finding)} — Good`,
        evidence: finding.display_value || finding.evidence,
      })),
  ]
  const busy = mutation.isPending || !!progress
  const history = (analyses ?? []) as Array<AuditSummary & { prospect?: { business_name?: string } }>
  const latest = latestReports(history)
  const groups = [
    { id: 'latest', label: 'Latest', rows: latest },
    { id: 'technical', label: 'Technical failures', rows: latest.filter(r => retryKind(r) === 'technical') },
    { id: 'visual', label: 'Visual failures', rows: latest.filter(r => retryKind(r) === 'visual') },
    { id: 'history', label: 'All reports', rows: history },
  ]
  const activeGroup = groups.find(g => g.id === filter) || groups[0]
  const normalizedAnalysisSearch = analysisSearch.trim().toLowerCase()
  const filteredAnalyses = activeGroup.rows.filter(row =>
    [row.website_url, row.prospect?.business_name].some(value => value?.toLowerCase().includes(normalizedAnalysisSearch)))
  const canRetry = (row: AuditSummary) => retryKind(row) === 'technical' ||
    (retryKind(row) === 'visual' && !!row.analysis_details?.screenshot_review?.pages?.some(p => p.image_path))
  const queue = filteredAnalyses.filter(canRetry)
  const runRetries = async (items: AuditSummary[]) => {
    if (busy || historyError || !items.length) return
    const batch = items.filter(canRetry)
    if (batch.length > 1 && !window.confirm(`Retry ${batch.length} failed ${filter === 'visual' ? 'visual reviews using the saved screenshots' : 'technical audits'}? This uses the configured provider quota. Prospect details will stay unchanged.`)) return
    stop.current = false
    setFeedback([])
    try {
      for (const [index, row] of batch.entries()) {
        if (stop.current) break
        const visual = retryKind(row) === 'visual'
        setProgress({ current: index + 1, total: batch.length, site: row.website_url })
        try {
          const record = visual ? await retryVisualReview(row.id) :
            (await analyzeWebsite(row.website_url, row.prospect_id, false, undefined, false)).record
          if (lastResult?.record?.id === row.id && visual) setLastResult({ ...lastResult, record, overallScore: record.overall_score })
          const message = visual ? (record.analysis_details?.visual_audit?.status === 'partial' ? 'Partial visual review saved' : 'Visual review saved') :
            (record.overall_score == null ? 'Partial report saved without a score' : 'Technical audit saved')
          setFeedback(old => [...old, { site: row.website_url, message, ok: true }])
        } catch (error) {
          const detail = error instanceof Error ? error.message : ''
          const message = visual && detail ? detail : auditIssue(detail)
          setFeedback(old => [...old, { site: row.website_url, message, ok: false }])
          if (/no available credit|rate limit|rejected its API key/i.test(detail)) break
        }
      }
    } finally {
      await Promise.all(['/website-analyses', '/dashboard/audit-snapshot', 'growth-center'].map(key =>
        queryClient.invalidateQueries({ queryKey: [key] })))
      setProgress(null)
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 animate-pulse rounded bg-slate-200" />
        <Card className="p-6">
          <div className="h-40 animate-pulse rounded bg-slate-200" />
        </Card>
      </div>
    )
  }
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">{localStorage.getItem('arlotech-login-mode') === 'blacksite' ? 'SURFACE RECON' : 'Website Intelligence'}</h1>
        <p className="text-sm text-slate-500 mt-1">Analyze a website or review saved technical and visual reports.</p>
      </div>

      <Card className="p-6">
        <form onSubmit={handleAnalyze} className="flex flex-col gap-3 sm:flex-row">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="Website address" placeholder="https://example.com"
            className="min-w-0 flex-1 px-3 py-2"
            disabled={busy}
          />
          <Button type="submit" disabled={busy || !url.trim()}>
            {mutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Analyzing...
              </>
            ) : (
              <>
                <Search className="h-4 w-4" />
                Analyze
              </>
            )}
          </Button>
        </form>
        <p className="mt-3 text-xs text-slate-500">
          A new analysis checks the homepage and up to three linked pages.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          New domains create a prospect. Existing domains stay linked to their prospect.
        </p>
        {mutation.isError && (
          <p className="mt-3 text-sm text-red-600">
            {mutation.error instanceof Error ? mutation.error.message : 'Analysis failed'}
          </p>
        )}
        {mutation.isPending && (
          <p className="mt-3 text-xs text-slate-500">
            Analyzing {mutation.variables?.url || 'the submitted website'} only. Previous reports are not re-analyzed. Visual review may take longer because it checks up to four pages on this website.
          </p>
        )}
      </Card>

      {lastResult && (
        <Card className="p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-800">{localStorage.getItem('arlotech-login-mode') === 'blacksite' ? 'LATEST RECON REPORTS' : 'Our latest website assessment'}</h2>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => handleCopyReport(lastResult)}>
                <Copy className="h-4 w-4" /> Copy
              </Button>
              <Button variant="secondary" size="sm" onClick={() => handleDownloadReport(lastResult.record || lastResult)}>
                <Download className="h-4 w-4" /> Export
              </Button>
            </div>
          </div>

          {lastResult.overallScore !== undefined && (
            <div>
              <div className="flex justify-between text-sm text-slate-600 mb-1">
                <span>{websiteScoreDisplay(lastResult.record).label}</span>
                <span className="font-semibold">
                  {websiteScoreDisplay(lastResult.record).score !== null
                    ? `${websiteScoreDisplay(lastResult.record).score}/100`
                    : 'Unavailable'}
                </span>
              </div>
              {websiteScoreDisplay(lastResult.record).score !== null && (
                <div className="h-2 rounded-full bg-slate-100">
                  <div
                    className={`h-2 rounded-full ${websiteScoreDisplay(lastResult.record).score >= 90 ? 'bg-green-500' : websiteScoreDisplay(lastResult.record).score >= 70 ? 'bg-lime-500' : websiteScoreDisplay(lastResult.record).score >= 50 ? 'bg-amber-500' : 'bg-red-500'}`}
                    style={{ width: `${websiteScoreDisplay(lastResult.record).score}%` }}
                  />
                </div>
              )}
            </div>
          )}

          <WebsiteScoreBreakdown analysis={lastResult.record} />

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="text-xs text-slate-500">Visual Design · 40%</p>
              <p className="text-lg font-bold text-slate-800">
                {typeof lastResult.record?.analysis_details?.visual_audit?.visual_score === 'number'
                  ? lastResult.record.analysis_details.visual_audit.visual_score
                  : 'Unavailable'}
              </p>
            </div>
            {(['performance', 'seo', 'accessibility', 'best-practices'] as const).map((k) => {
              const score = lastResult.pagespeed?.lighthouseResult?.categories?.[k]?.score
              const percent = typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1
                ? Math.round(score * 100)
                : null
              const rating = rateCategoryScore(percent)
              return (
                <div key={k} className="rounded-lg border border-slate-200 p-3">
                  <p className="text-xs text-slate-500">{lighthouseCategoryLabel(k)}</p>
                  <p className="text-lg font-bold text-slate-800">{percent === null ? 'Unavailable' : percent}</p>
                  {rating && <p className="mt-1 text-xs font-medium text-slate-600">{rating}</p>}
                </div>
              )
            })}
          </div>
          <p className="text-xs text-slate-500">SEO means search engine optimization: how easily search engines can find and understand your pages. Scores come from Lighthouse/PageSpeed.</p>

          {lastResult.record?.analysis_details?.score_explanation && (
            <div>
              <h3 className="text-sm font-semibold text-slate-700 mb-1">How we calculated the score</h3>
              <p className="text-sm text-slate-600">{clientFriendlyAuditText(lastResult.record.analysis_details.score_explanation)}</p>
            </div>
          )}
          {lastResult.record?.analysis_details?.audit_completeness && (
            <div className="rounded-lg border border-slate-200 p-3">
              <h3 className="text-sm font-semibold text-slate-700">What we reviewed</h3>
              <p className="mt-1 text-xs text-slate-600">
                {lastResult.record.analysis_details.audit_completeness.completeness_percent}% coverage ·
                {' '}{lastResult.record.analysis_details.audit_completeness.inspected_viewport_count}/
                {lastResult.record.analysis_details.audit_completeness.requested_viewport_count} PageSpeed viewports inspected.
              </p>
              {lastResult.record.analysis_details.audit_completeness.limitations?.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-500">
                  {lastResult.record.analysis_details.audit_completeness.limitations.slice(0, 4).map((item: string, index: number) => (
                    <li key={index}>{clientFriendlyAuditText(item)}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <VisualReviewPanel audit={lastResult.record?.analysis_details?.screenshot_review} visualAudit={lastResult.record?.analysis_details?.visual_audit} />
          {lastResult.record?.findings?.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-slate-700 mb-2">What we found ({lastResult.record.findings.length})</h3>
              <ul className="space-y-2">
                {lastResult.record.findings.map((item: any) => (
                  <li key={item.id} className="rounded-lg border border-slate-200 p-3">
                    <p className="text-sm font-medium text-slate-800">{auditFindingTitle(item)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {item.assessment_rating
                        ? `Assessment: ${item.assessment_rating}`
                        : item.source === 'lighthouse'
                          ? 'Measured by Lighthouse/PageSpeed'
                          : 'Observed in the inspected page HTML'}
                    </p>
                    {item.evidence && <p className="mt-1 text-xs text-slate-600"><strong>Evidence:</strong> {item.evidence}</p>}
                    <p className="mt-2 text-xs text-slate-600"><strong>Why it matters:</strong> {auditFindingWhy(item)}</p>
                    <p className="mt-1 text-xs text-slate-700"><strong>What we recommend:</strong> {auditFindingRecommendation(item)}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {lastResult.record?.analysis_details?.optimization_opportunities?.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-slate-700 mb-2">Possible improvements to review (estimated, not confirmed problems)</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
                {lastResult.record.analysis_details.optimization_opportunities.map((item: any) => (
                  <li key={item.id} className="rounded-lg border border-slate-200 p-3">
                    <p className="font-medium text-slate-800">{auditFindingTitle(item)}</p>
                    <p className="mt-1 text-xs text-slate-600"><strong>What we found:</strong> {clientFriendlyAuditText(item.evidence || 'PageSpeed identified a possible improvement; see the estimate below.')}</p>
                    <p className="mt-1 text-xs text-slate-600"><strong>Why it matters:</strong> {auditFindingWhy(item)}</p>
                    <p className="mt-1 text-xs text-slate-700"><strong>What we recommend:</strong> {auditFindingRecommendation(item)}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {lastResult.record?.positive_observations?.length ? (
            <div>
              <h3 className="text-sm font-semibold text-slate-700 mb-1">Evidence-based positive observations</h3>
              <ul className="list-disc pl-5 text-sm text-slate-600 space-y-1">
                {lastResult.record.positive_observations.map((p: any, i: number) => (
                  <li key={p.id || i}>{clientFriendlyAuditText(`${p.title} — ${p.evidence}`)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {lastResult.content && (
            <div className="text-xs text-slate-500">
              Extracted: {lastResult.content.wordCount} words, {lastResult.content.h1Count} H1, {lastResult.content.images.total} images ({lastResult.content.images.missingAlt} without alt attributes in inspected HTML).
              {lastResult.content.metaDescription ? ' Meta description present.' : ' No meta description.'}
            </div>
          )}
        </Card>
      )}

      {historyError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <span>Could not load audit history. {analyses?.length ? 'Showing the last saved results.' : 'Your reports may still be available.'}</span>
          <Button variant="secondary" onClick={() => void refetch()} disabled={isFetching}>Retry history</Button>
        </div>
      )}
      <section aria-labelledby="past-website-analyses-heading" className="space-y-4">
        <div className="work-heading">
          <div><h2 id="past-website-analyses-heading">Audit history</h2><p>Latest shows the most recent report for each prospect.</p></div>
          <label className="work-search"><Search size={16}/><input type="search" aria-label="Search past website analyses"
            placeholder="Search site or business" value={analysisSearch} onChange={e => {setAnalysisSearch(e.target.value);setLimit(15)}}/></label>
        </div>
        {history && <nav aria-label="Audit filters" className="work-switch audit-switch">
          {groups.map(g => <button key={g.id} aria-pressed={activeGroup.id === g.id} disabled={!!progress}
            onClick={() => {setParams({ filter: g.id }, { replace: true });setLimit(15);setFeedback([])}}>
            {g.label}<span>{analyses ? g.rows.length : '—'}</span>
          </button>)}
        </nav>}
        <div className="work-heading">
          <small aria-live="polite">{historyError && !analyses ? 'History unavailable' : `Showing ${Math.min(limit, filteredAnalyses.length)} of ${filteredAnalyses.length} reports`}</small>
          {['technical','visual'].includes(filter) && queue.length > 1 && <button type="button" className="work-quiet"
            disabled={busy || !!historyError} onClick={() => void runRetries(queue)}><RotateCw size={14}/>Retry {queue.length} failed {filter === 'visual' ? 'reviews' : 'audits'}</button>}
        </div>
        {(progress || feedback.length > 0) && <div className="work-panel audit-feedback" role="status">
          <div className="work-heading">
            <strong>{progress ? `Checking ${progress.current} of ${progress.total} · ${progress.site}` :
              `${feedback.length} checked · ${feedback.filter(f=>f.ok).length} saved · ${feedback.filter(f=>!f.ok).length} still failed`}</strong>
            <button className="work-link" onClick={() => { if (progress) { stop.current = true; toast.info('Stopping after the current check') } else setFeedback([]) }}>
              {progress ? 'Stop after this check' : 'Dismiss'}
            </button>
          </div>
          {feedback.map((item,i) => <p key={i} data-success={item.ok}>{item.site} · {item.message}</p>)}
        </div>}
        <div className="audit-list">
          {filteredAnalyses.slice(0,limit).map((analysis: any) => {
            const kind = retryKind(analysis)
            const score = websiteScoreDisplay(analysis)
            const visual = analysis.analysis_details?.visual_audit
            const date = analysis.analyzed_at || analysis.created_at
            const host = analysis.website_url?.replace(/^https?:\/\//i, '').replace(/\/$/, '')
            const action = canRetry(analysis)
            const working = progress?.site === analysis.website_url || (mutation.isPending && mutation.variables?.url === analysis.website_url)
            return <article key={analysis.id} className="audit-row">
              <button className="audit-site" type="button" aria-label={`View website analysis for ${analysis.website_url}`} onClick={() => setSelected(analysis)}>
                <span className="audit-icon"><Globe size={18}/></span>
                <span><strong>{analysis.prospect?.business_name || host}</strong>
                  <small>{analysis.prospect?.business_name && host + ' · '}{date && format(new Date(date), 'd MMM yyyy')}</small>
                  {kind === 'technical' && analysis.analysis_details?.technical_retry?.checked_at && <small>Retried {format(new Date(analysis.analysis_details.technical_retry.checked_at), 'd MMM yyyy')}</small>}
                  {kind === 'technical' && <small className="audit-reason">{auditIssue(analysis.analysis_details?.technical_retry?.reason || analysis.error_message)}</small>}
                  {kind === 'visual' && <small className="audit-reason">{action ? 'Saved screenshots available' : 'Re-analyze to collect new screenshots'}</small>}
                </span>
              </button>
              <div className="audit-state">
                <span data-kind={kind || 'ok'}>{kind === 'technical' ? 'Technical failure' : kind === 'visual' ? 'Visual failure' : analysis.analysis_status}</span>
                <small>{visual?.analyzed_at ? 'Visual · ' + format(new Date(visual.analyzed_at), 'd MMM yyyy') :
                  analysis.analysis_status === 'completed' ? (analysis.findings?.length || 0) + ' findings' : 'No report'}</small>
              </div>
              <div className="audit-score"><strong>{score.score ?? '—'}</strong><small>{score.score == null ? 'No score' : score.provisional ? 'Provisional' : 'Score / 100'}</small></div>
              <div className="audit-actions">
                <button className="work-link" onClick={() => setSelected(analysis)}>View</button>
                <button type="button" className="work-quiet" disabled={busy || (!!historyError && action)}
                  onClick={() => action ? void runRetries([analysis]) : mutation.mutate({ url: analysis.website_url, prospectId: analysis.prospect_id, reanalyze: true })}>
                  {working ? <Loader2 size={14} className="animate-spin"/> : <RotateCw size={14}/>}
                  {working ? 'Checking…' : action ? (kind === 'visual' ? 'Retry visual review only' : 'Retry technical audit') : 'Re-analyze website'}
                </button>
              </div>
            </article>
          })}
          {!filteredAnalyses.length && !historyError && <div className="work-panel text-center text-sm">
            {normalizedAnalysisSearch ? 'No reports match this search.' : filter === 'visual' || filter === 'technical' ? 'No current failures in this category.' : 'No saved reports yet. Analyze a website to get started.'}
          </div>}
        </div>
        {limit < filteredAnalyses.length && <button type="button" className="work-quiet w-full" onClick={() => setLimit(n => n+15)}>Show more reports</button>}
      </section>

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setSelected(null)}>
          <div
            ref={selectedDialogRef}
            className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="analysis-dialog-title"
            tabIndex={-1}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 id="analysis-dialog-title" className="text-lg font-semibold text-slate-800">{selected.website_url}</h2>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => mutation.mutate({
                    url: selected.website_url,
                    prospectId: selected.prospect_id,
                    reanalyze: true,
                  })}
                  disabled={busy}
                >
                  {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
                  {mutation.isPending ? 'Analyzing...' : 'Re-analyze'}
                </Button>
                <Button variant="secondary" size="sm" ariaLabel="Copy report" onClick={() => handleCopyReport(selected)}><Copy className="h-4 w-4" /></Button>
                <Button variant="secondary" size="sm" ariaLabel="Download report" onClick={() => handleDownloadReport(selected)}><Download className="h-4 w-4" /></Button>
                <button type="button" onClick={() => setSelected(null)} aria-label="Close report" className="p-1 text-slate-500 hover:text-slate-700"><X className="h-5 w-5" /></button>
              </div>
            </div>

            {selected.overall_score !== null && (
              <div className="mb-4">
                <div className="flex justify-between text-sm text-slate-600 mb-1">
                  <span>{websiteScoreDisplay(selected).label}</span>
                  <span>{websiteScoreDisplay(selected).score}/100</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100">
                  <div className={`h-2 rounded-full ${(websiteScoreDisplay(selected).score ?? 0) >= 90 ? 'bg-green-500' : (websiteScoreDisplay(selected).score ?? 0) >= 70 ? 'bg-lime-500' : (websiteScoreDisplay(selected).score ?? 0) >= 50 ? 'bg-amber-500' : 'bg-red-500'}`} style={{ width: `${websiteScoreDisplay(selected).score ?? 0}%` }} />
                </div>
              </div>
            )}
            {selected.overall_score === null && (
              <p className="mb-4 text-sm text-amber-700">
                {websiteScoreDisplay(selected).isUnified
                  ? 'We could not calculate a score because none of the scoring categories returned a valid result.'
                  : 'We could not calculate an overall website score because PageSpeed did not return results for every required area.'}
              </p>
            )}

            <WebsiteScoreBreakdown analysis={selected} />

            {selected.category_scores && (
              <div className="mb-4">
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Category Scores</h3>
                <p className="mb-2 text-xs text-slate-500">SEO means search engine optimization: how easily search engines can find and understand your pages. Scores come from Lighthouse/PageSpeed.</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(['performance', 'seo', 'accessibility', 'best-practices'] as const).map((k) => (
                    <div key={k} className="rounded-lg border border-slate-200 p-2 text-center">
                      <p className="text-xs text-slate-500">{lighthouseCategoryLabel(k)}</p>
                      <p className="text-base font-bold text-slate-800">{String(selected.category_scores?.[k] ?? 'Unavailable')}</p>
                      {rateCategoryScore(selected.category_scores?.[k]) && (
                        <p className="text-xs text-slate-500">{rateCategoryScore(selected.category_scores?.[k])}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <VisualReviewPanel audit={selected.analysis_details?.screenshot_review} visualAudit={selected.analysis_details?.visual_audit} />
            {selected.analysis_details?.score_explanation && (
              <p className="mb-4 text-sm text-slate-600">{clientFriendlyAuditText(selected.analysis_details.score_explanation)}</p>
            )}
            {selected.analysis_details?.audit_completeness && (
              <div className="mb-4 rounded-lg border border-slate-200 p-3">
                <h3 className="text-sm font-semibold text-slate-700">What we reviewed</h3>
                <p className="mt-1 text-xs text-slate-600">
                  {selected.analysis_details.audit_completeness.completeness_percent}% coverage ·
                  {' '}{selected.analysis_details.audit_completeness.inspected_viewport_count}/
                  {selected.analysis_details.audit_completeness.requested_viewport_count} PageSpeed viewports inspected.
                </p>
                {selected.analysis_details.audit_completeness.limitations?.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-500">
                    {selected.analysis_details.audit_completeness.limitations.map((item: string, index: number) => <li key={index}>{clientFriendlyAuditText(item)}</li>)}
                  </ul>
                )}
              </div>
            )}

            <div className="mb-4">
              <h3 className="text-sm font-semibold text-slate-700 mb-2">What we found ({selectedProblemFindings.length})</h3>
              <div className="max-h-64 space-y-2 overflow-auto">
                {selectedProblemFindings.map((f: any, i: number) => (
                  <div key={f.id || i} className="rounded-lg border border-slate-200 p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium text-slate-800">{auditFindingTitle(f)}</p>
                      <Badge variant="default">{f.assessment_rating || (f.source === 'lighthouse' ? 'Measured by Lighthouse/PageSpeed' : 'Observed in page HTML')}</Badge>
                    </div>
                    {f.evidence && <p className="mt-1 text-xs text-slate-600"><strong>What we found:</strong> {f.evidence}</p>}
                    <p className="mt-1 text-xs text-slate-600"><strong>Why it matters:</strong> {auditFindingWhy(f)}</p>
                    <p className="mt-1 text-xs text-slate-700"><strong>What we recommend:</strong> {auditFindingRecommendation(f)}</p>
                  </div>
                ))}
                {selectedProblemFindings.length === 0 && (
                  <p className="text-xs text-slate-400">No findings recorded.</p>
                )}
              </div>
            </div>

            {selected.analysis_details?.optimization_opportunities?.length ? (
              <div className="mb-4">
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Possible improvements to review (estimated, not confirmed problems)</h3>
                <ul className="space-y-2">
                  {selected.analysis_details.optimization_opportunities.map((item: any) => (
                    <li key={item.id} className="rounded-lg border border-slate-200 p-3">
                      <p className="text-sm font-medium text-slate-800">{auditFindingTitle(item)}</p>
                      <p className="mt-1 text-xs text-slate-600"><strong>What we found:</strong> {item.evidence}</p>
                      <p className="mt-1 text-xs text-slate-600"><strong>Why it matters:</strong> {auditFindingWhy(item)}</p>
                      <p className="mt-1 text-xs text-slate-700"><strong>What we recommend:</strong> {auditFindingRecommendation(item)}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {selected.analysis_details?.diagnostics?.length ? (
              <div className="mb-4">
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Other Lighthouse checks (not scored problems)</h3>
                <ul className="space-y-1 text-sm text-slate-600">
                  {selected.analysis_details.diagnostics.map((item: any) => (
                    <li key={item.id}>
                      <strong>{auditFindingTitle(item)}:</strong> {clientFriendlyAuditText(item.evidence)}
                      <p className="mt-1 text-xs text-slate-500">{auditFindingWhy(item)}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {selectedPositiveObservations.length ? (
              <div>
                <h3 className="text-sm font-semibold text-slate-700 mb-2">What is working well</h3>
                <ul className="list-disc pl-5 text-sm text-slate-600 space-y-1">
                  {selectedPositiveObservations.map((p: any, i: number) => (
                    <li key={p.id || i}>{clientFriendlyAuditText(`${p.title || p}${p.evidence ? ` — ${p.evidence}` : ''}`)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
