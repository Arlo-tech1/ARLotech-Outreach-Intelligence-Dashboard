import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { getCurrentUserId, supabase } from '@/lib/supabase'
import { analyzeWebsite, retryVisualReview } from '@/lib/websiteAnalysis'
import { exportWebsiteAnalysisPdf } from '@/lib/exportPdf'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Globe, AlertCircle, Clock, Loader2, Search, X, Download, Copy, RotateCw } from 'lucide-react'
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

  const retryVisual = useMutation({
    mutationFn: retryVisualReview,
    onSuccess: async (record: any) => {
      if (selected?.id === record.id) setSelected({ ...selected, ...record })
      if (lastResult?.record?.id === record.id) setLastResult({ ...lastResult, record, overallScore: record.overall_score })
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['/website-analyses'] }),
        queryClient.invalidateQueries({ queryKey: ['growth-center'] })])
      toast.success('Visual review and website score refreshed')
    },
    onError: (error: Error) => toast.error(error.message),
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
  const normalizedAnalysisSearch = analysisSearch.trim().toLowerCase()
  const filteredAnalyses = (analyses ?? []).filter((analysis: any) => {
    if (!normalizedAnalysisSearch) return true
    const searchableText = `${analysis.website_url ?? ''} ${analysis.prospect?.business_name ?? ''}`.toLowerCase()
    return searchableText.includes(normalizedAnalysisSearch)
  })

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
        <p className="text-sm text-slate-500 mt-1">Website findings and practical recommendations from Arlotech Digital Solutions.</p>
      </div>

      <Card className="p-6">
        <form onSubmit={handleAnalyze} className="flex flex-col gap-3 sm:flex-row">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com"
            className="flex-1"
            disabled={mutation.isPending || retryVisual.isPending}
          />
          <Button type="submit" disabled={mutation.isPending || !url.trim()}>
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
          Visual review is included automatically for the homepage and up to three same-site pages.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Website analyses are linked to an existing prospect when the domain matches, or added as a new prospect with an unverified domain-based name.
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
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="past-website-analyses-heading" className="text-lg font-semibold text-slate-800">Past website analyses</h2>
            <p className="mt-1 text-sm text-slate-500">These saved reports are history, not new analyses. Search by website address or business name.</p>
          </div>
          <label className="relative block w-full sm:max-w-sm">
            <span className="sr-only">Search past website analyses</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={analysisSearch}
              onChange={(event) => setAnalysisSearch(event.target.value)}
              placeholder="Search past analyses..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-arlotech focus:outline-none focus:ring-2 focus:ring-arlotech/20"
            />
          </label>
        </div>
        <p aria-live="polite" className="text-xs text-slate-500">
          {historyError && !analyses ? 'History unavailable' : <>Showing {filteredAnalyses.length} of {analyses?.length ?? 0} saved reports.</>}
        </p>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredAnalyses.length > 0 ? filteredAnalyses.map((analysis: any) => (
            <article
              key={analysis.id}
              className="rounded-xl border border-slate-200 bg-white p-5 text-left shadow-sm transition-shadow hover:shadow-md"
            >
            <button
              type="button"
              onClick={() => setSelected(analysis)}
              aria-label={`View website analysis for ${analysis.website_url}`}
              className="w-full cursor-pointer rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arlotech"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Globe className="h-5 w-5 text-arlotech" />
                  <span className="text-sm font-medium text-slate-700 truncate max-w-[180px]">{analysis.website_url}</span>
                </div>
                <Badge variant="default">{analysis.analysis_status}</Badge>
              </div>

              {analysis.overall_score !== null && (
                <div className="mb-3">
                  <div className="flex justify-between text-sm text-slate-600 mb-1">
                    <span>{websiteScoreDisplay(analysis).label}</span>
                    <span>{websiteScoreDisplay(analysis).score}/100</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100">
                    <div
                      className={`h-2 rounded-full ${(websiteScoreDisplay(analysis).score ?? 0) >= 70 ? 'bg-green-500' : (websiteScoreDisplay(analysis).score ?? 0) >= 40 ? 'bg-amber-500' : 'bg-red-500'}`}
                      style={{ width: `${(websiteScoreDisplay(analysis).score ?? 0) * 1.0}%` }}
                    />
                  </div>
                  {websiteScoreDisplay(analysis).isUnified && websiteScoreDisplay(analysis).provisional && (
                    <p className="mt-1 text-xs text-amber-700">Some scoring categories were unavailable; this score is provisional.</p>
                  )}
                </div>
              )}
              {analysis.overall_score === null && (
                <p className="mb-3 text-xs text-amber-700">
                  {websiteScoreDisplay(analysis).isUnified
                    ? 'A score is unavailable because none of the scoring categories returned a valid result.'
                    : 'Technical score unavailable; one or more category scores were not returned.'}
                </p>
              )}

              {analysis.category_scores && (
                <div className="mb-3 grid grid-cols-2 gap-1 text-xs text-slate-500">
                  {Object.entries(analysis.category_scores).map(([k, v]) => (
                    <div key={k} className="flex justify-between">
                      <span>{k.replace(/-/g, ' ')}</span>
                      <span className="font-medium text-slate-700">{String(v ?? 'Unavailable')}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-slate-500 mb-3">
                <Clock className="h-3 w-3" />
                {analysis.analysis_provider || 'Custom'} • {format(new Date(analysis.analyzed_at), 'MMM d')}
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-500">
                <AlertCircle className="h-3 w-3" />
                {analysis.findings?.length ?? 0} findings • {analysis.positive_observations?.length ?? 0} positives
              </div>
            </button>
            {analysis.analysis_status === 'failed' && (
              <p className="mt-2 break-words text-xs text-red-700">{analysis.error_message || 'Website analysis failed. Check the URL and retry.'}</p>
            )}
            {analysis.analysis_details?.visual_audit?.status === 'failed' && (
              <div className="mt-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-950">
                <p>Visual review failed. The technical report is still available.</p>
                {analysis.analysis_details?.screenshot_review?.pages?.some((page: { image_path?: string }) => page.image_path) &&
                  <Button className="mt-2" size="sm" variant="secondary"
                    onClick={() => retryVisual.mutate(analysis.id)} disabled={retryVisual.isPending || mutation.isPending}>
                    {retryVisual.isPending && retryVisual.variables === analysis.id ? 'Retrying…' : 'Retry visual review only'}
                  </Button>}
              </div>
            )}
            <Button
              variant="secondary"
              size="sm"
              className="mt-4 w-full"
              onClick={() => mutation.mutate({
                url: analysis.website_url,
                prospectId: analysis.prospect_id,
                reanalyze: true,
              })}
              disabled={mutation.isPending || retryVisual.isPending}
            >
              {mutation.isPending
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <RotateCw className="h-4 w-4" />}
              {mutation.isPending ? 'Analyzing website...' : 'Re-analyze website'}
            </Button>
            </article>
          )) : historyError ? null : (
            <div className="col-span-full rounded-xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
              <p className="text-sm text-slate-500">
                {normalizedAnalysisSearch
                  ? `No saved website analyses match "${analysisSearch.trim()}".`
                  : 'No past website analyses yet. Enter a website URL above to analyze one website.'}
              </p>
            </div>
          )}
        </div>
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
                  disabled={mutation.isPending || retryVisual.isPending}
                >
                  {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
                  {mutation.isPending ? 'Analyzing...' : 'Re-analyze'}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => handleCopyReport(selected)}><Copy className="h-4 w-4" /></Button>
                <Button variant="secondary" size="sm" onClick={() => handleDownloadReport(selected)}><Download className="h-4 w-4" /></Button>
                <button type="button" onClick={() => setSelected(null)} className="p-1 text-slate-500 hover:text-slate-700"><X className="h-5 w-5" /></button>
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
