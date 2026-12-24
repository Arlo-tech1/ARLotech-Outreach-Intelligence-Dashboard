export const CATEGORY_KEYS = ['performance','seo','accessibility','best-practices'] as const
const WEIGHTS = { visual_design:.4,performance:.18,seo:.15,accessibility:.15,'best-practices':.12 } as const
export function normalizedHost(url: string) {
  const u = new URL(url)
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('Invalid public website')
  return u.hostname.toLowerCase().replace(/^www\./,'').replace(/\.$/,'')
}
export function sameWebsite(a: string, b: string) {
  try { return normalizedHost(a) === normalizedHost(b) } catch { return false }
}
export function extractMetrics(payload: any, requested: string) {
  const lr=payload?.lighthouseResult
  const final=lr?.finalDisplayedUrl || lr?.finalUrl || payload?.id
  if (!lr || lr.runtimeError || typeof final!=='string' || !sameWebsite(requested,final)) throw new Error('PageSpeed did not verify the intended website.')
  const scores = Object.fromEntries(CATEGORY_KEYS.map(k=>{
    const n=lr.categories?.[k]?.score
    return [k, typeof n==='number' && Number.isFinite(n) && n>=0 && n<=1 ? Math.round(n*100):null]
  })) as Record<typeof CATEGORY_KEYS[number],number|null>
  if (Object.values(scores).some(v=>v===null)) throw new Error('PageSpeed did not return all four category scores.')
  return {scores,final,lr}
}
export function unifiedTechnical(scores: Record<string,number|null>) {
  const s={...scores,visual_design:null} as Record<keyof typeof WEIGHTS,number|null>
  const entries=Object.entries(WEIGHTS) as [keyof typeof WEIGHTS,number][]
  const available=entries.filter(([k])=>typeof s[k]==='number' && Number.isFinite(s[k]) && s[k]!>=0 && s[k]!<=100)
  const weight=available.reduce((n,[,w])=>n+w,0)
  const breakdown=Object.fromEntries(entries.map(([k,w])=>[k,{score:available.some(([v])=>v===k)?s[k]:null,configured_weight_percent:w*100,applied_weight_percent:available.some(([v])=>v===k)?w/weight*100:0,weighted_contribution:available.some(([v])=>v===k)?s[k]!*w/weight:null}]))
  const unrounded=weight?available.reduce((n,[k,w])=>n+s[k]!*w/weight,0):null
  const score=unrounded===null?null:Math.round(unrounded)
  return {version:'unified-v1',score,unrounded_score:unrounded===null?null:Number(unrounded.toFixed(2)),provisional:true,interpretation:score===null?null:score>=90?'Excellent':score>=80?'Very Good':score>=70?'Good':score>=60?'Fair':score>=40?'Needs Improvement':'Poor',available_categories:available.map(([k])=>k),unavailable_categories:entries.filter(([k])=>!available.some(([v])=>v===k)).map(([k])=>k),breakdown}
}
export function draftDigestInput(subject:string,body:string) {return subject+'\x1f'+body}
export function eligibleConsent(c: any, job: any, lead: any, now=Date.now()) {
  return !!c && !!lead && c.user_id===job.user_id && c.id===job.consent_id && c.prospect_id===job.prospect_id &&
    c.recipient_email===job.recipient_email && lead.email?.trim().toLowerCase()===job.recipient_email &&
    !c.revoked_at && c.scope==='arlotech_audit_marketing' &&
    Number.isFinite(Date.parse(c.opt_in_at)) && Date.parse(c.opt_in_at)<=now &&
    Number.isFinite(Date.parse(c.verified_at)) && Date.parse(c.verified_at)<=now &&
    typeof c.source==='string' && c.source.trim().length>=8 && typeof c.evidence==='string' && c.evidence.trim().length>=20 &&
    !lead.do_not_contact && lead.status!=='Do Not Contact'
}
export function materiallyValidDraft(d:any,j:any) {
  return !!d && d.user_id===j.user_id && d.id===j.draft_id && d.prospect_id===j.prospect_id &&
    d.status==='approved' && !!d.approved_at && typeof d.subject==='string' && d.subject.trim().length>0 && d.subject.length<=200 &&
    typeof d.body==='string' && d.body.trim().length>0 && d.body.length<=12000 &&
    !/\b(?:as an ai|artificial intelligence generated|i (?:cannot|can't|do not|don't) access|insert (?:name|business)|\[business name\])\b/i.test(d.subject+' '+d.body)
}
