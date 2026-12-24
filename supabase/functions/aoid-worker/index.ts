import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { assertSafeExternalUrl, isPublicIpAddress } from '../extract-content/safety.ts'
import { handleOutreach } from '../send-outreach/handler.ts'
import { CATEGORY_KEYS, normalizedHost, sameWebsite, extractMetrics, unifiedTechnical, eligibleConsent, materiallyValidDraft } from './policy.ts'

import { validateReviewedPackage, buildWorkerPayload } from './report.ts'

type Job = {id:string;user_id:string;prospect_id:string;kind:'audit'|'send';draft_id:string|null;consent_id:string|null;recipient_email:string|null;expected_website:string|null;reviewed_digest:string|null}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const json=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const base = Deno.env.get('SUPABASE_URL')
const db = base && key ? createClient(base,key,{auth:{autoRefreshToken:false,persistSession:false}}) : null
async function cfg(j:Job) {
 const {data,error}=await db!.from('aoid_worker_control').select('enabled,sending_enabled,daily_send_limit').eq('user_id',j.user_id).maybeSingle()
 if(error || !data?.enabled || (j.kind==='send'&&!data.sending_enabled)) throw new Error('Worker disabled.')
 return data
}
async function lead(j:Job) {
 const {data,error}=await db!.from('prospects').select('id,user_id,business_name,website,email,do_not_contact,status').eq('id',j.prospect_id).eq('user_id',j.user_id).maybeSingle()
 if(error || !data) throw new Error('Owned prospect not found.')
 return data
}
async function updateJob(j:Job,state:string,result:Record<string,unknown>) {
 const {error}=await db!.from('aoid_worker_jobs').update({state,finished_at:new Date().toISOString(),result}).eq('id',j.id).eq('user_id',j.user_id).eq('state','running')
 if(error) throw new Error('Could not persist job result.')
}
async function checkPublic(url:string) {
 const u=new URL(url);assertSafeExternalUrl(u)
 const host=normalizedHost(url)
 // DNS validation checks the exact hostname, not just the normalized host used for match.
 const hostname=u.hostname.replace(/^\[|\]$/g,'')
 if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)||hostname.includes(':')) {if(!isPublicIpAddress(hostname))throw new Error('Private website blocked.');return}
 if(!host.includes('.'))throw new Error('Local destination blocked.')
 const r=await Promise.allSettled([Deno.resolveDns(hostname,'A'),Deno.resolveDns(hostname,'AAAA')])
 const ips=r.flatMap(x=>x.status==='fulfilled'?x.value:[])
 if(!ips.length||ips.some(x=>!isPublicIpAddress(x)))throw new Error('Website is not publicly resolvable.')
}
async function pagespeed(url:string,strategy:'mobile'|'desktop') {
 await checkPublic(url)
 const apiKey=Deno.env.get('PAGESPEED_API_KEY')
 if(!apiKey)throw new Error('PageSpeed is not configured.')
 const endpoint=new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed')
 endpoint.searchParams.set('url',url);endpoint.searchParams.set('strategy',strategy);endpoint.searchParams.set('key',apiKey)
 for(const k of CATEGORY_KEYS)endpoint.searchParams.append('category',k)
 let r:Response
 try {r=await fetch(endpoint,{signal:AbortSignal.timeout(55_000)})}catch{throw new Error('PageSpeed request failed or timed out.')}
 if(!r.ok)throw new Error('PageSpeed HTTP '+r.status+'.')
 return extractMetrics(await r.json(),url)
}
function confirmedFindings(lr:any,strategy:string) {
 const weighted=new Set<string>()
 for(const cat of Object.values(lr.categories??{}) as any[])for(const ref of cat.auditRefs??[])if(ref.weight>0)weighted.add(ref.id)
 return Object.entries(lr.audits??{}).flatMap(([id,v]:[string,any])=>{
  if(!weighted.has(id)||typeof v.score!=='number'||v.score>=0.9||v.score<0||!v.title||!['binary','numeric'].includes(v.scoreDisplayMode))return []
  // Do not infer actual business/user impact from a lab run; source is explicit.
  return [{id:'worker-'+strategy+'-'+id,audit_id:id,source:'lighthouse',classification:'verified_issue',verified:true,title:String(v.title).slice(0,180),evidence:v.displayValue||'Lighthouse reported an audit score of '+Math.round(v.score*100)+'/100 ('+strategy+' lab test).',display_value:v.displayValue??null,explanation:String(v.description||'').slice(0,500),recommended_fix:'Review this measured Lighthouse issue in the '+strategy+' profile before changing the website.',priority:v.score<0.5?'high':'medium',confidence:'high',status:'open'}]
 }).slice(0,20)
}
async function runAudit(j:Job) {
 const p=await lead(j);await cfg(j)
 if(!p.website||p.website!==j.expected_website)throw new Error('Website changed after queueing.')
 // Two bounded home-page lab requests; no false visual score or form submissions.
 const settled=await Promise.allSettled([pagespeed(p.website,'mobile'),pagespeed(p.website,'desktop')])
 const mobile=settled[0].status==='fulfilled'?settled[0].value:null
 const desktop=settled[1].status==='fulfilled'?settled[1].value:null
 const primary=mobile??desktop, strategy=mobile?'mobile':'desktop'
 const errors=settled.flatMap((x,i)=>x.status==='rejected'?[((i===0?'mobile':'desktop')+': '+String(x.reason?.message??'Unavailable')).slice(0,180)]:[])
 if(!primary) {await updateJob(j,'failed',{scope:'Homepage lab scoring only',errors});return}
 // Check owner, current URL and enabled state again before saving.
 const current=await lead(j);await cfg(j)
 if(current.website!==p.website)throw new Error('Website changed during audit.')
 const {data:previous,error:prevErr}=await db!.from('website_analyses').select('id,website_url,findings,positive_observations,analysis_details,updated_at').eq('user_id',j.user_id).eq('prospect_id',j.prospect_id).eq('analysis_status','pending').order('created_at',{ascending:false}).limit(1).maybeSingle()
 if(prevErr)throw new Error('Could not inspect existing audit.')
 const prior=previous && sameWebsite(previous.website_url,p.website)?previous:null
 const findings=[...(Array.isArray(prior?.findings)?prior!.findings.filter((x:any)=>!String(x?.id).startsWith('worker-')):[]),...confirmedFindings(primary.lr,strategy)]
 const provisional=unifiedTechnical(primary.scores)
 const technical=Math.round(primary.scores.performance!*.30+primary.scores.seo!*.25+primary.scores.accessibility!*.25+primary.scores['best-practices']!*.20)
 const details={...(prior?.analysis_details||{}),score_explanation:'Provisional score from '+strategy+' Lighthouse lab test; visual design was not scored.',unified_score:provisional,technical_score:{methodology:'Weighted Lighthouse category score',weights:{performance:30,seo:25,accessibility:25,'best-practices':20},value:technical,missing_categories:[]},audit_completeness:{status:'partial',missing_categories:[],limitations:['Homepage lab tests only. Visual score, interactive functionality and form delivery not assessed.',...errors]},worker_run:{job_id:j.id,primary_viewport:strategy,viewport_scores:{mobile:mobile?.scores??null,desktop:desktop?.scores??null},errors,checked_at:new Date().toISOString()}}
 const record={website_url:p.website,overall_score:provisional.score,category_scores:primary.scores,performance_score:primary.scores.performance,seo_score:primary.scores.seo,accessibility_score:primary.scores.accessibility,best_practices_score:primary.scores['best-practices'],findings,positive_observations:prior?.positive_observations??[],analysis_details:details,analysis_status:'completed',analysis_provider:'pagespeed-worker',analyzed_at:new Date().toISOString(),error_message:null}
 const result=prior?await db!.from('website_analyses').update(record).eq('id',prior.id).eq('user_id',j.user_id).eq('analysis_status','pending').eq('updated_at',prior.updated_at).select('id').single():await db!.from('website_analyses').insert({...record,user_id:j.user_id,prospect_id:j.prospect_id}).select('id').single()
 if(result.error||!result.data)throw new Error('Audit changed or result could not be saved.')
 await updateJob(j,'completed',{audit_id:result.data.id,score:provisional.score,provisional:true,primary_viewport:strategy,viewport_scores:details.worker_run.viewport_scores,findings:findings.length,errors})
}
async function readSend(j:Job) {
 await cfg(j)
 const p=await lead(j)
 const [c,d,prior,report]=await Promise.all([
  db!.from('aoid_worker_consents').select('*').eq('id',j.consent_id!).eq('user_id',j.user_id).eq('prospect_id',j.prospect_id).maybeSingle(),
  db!.from('email_drafts').select('*').eq('id',j.draft_id!).eq('user_id',j.user_id).eq('prospect_id',j.prospect_id).maybeSingle(),
  db!.from('email_messages').select('id').eq('user_id',j.user_id).eq('direction','outbound').ilike('recipient_email',j.recipient_email!.replace(/[\\%_]/g,'\\$&')).limit(1),
  db!.from('aoid_worker_reports').select('*').eq('draft_id',j.draft_id!).eq('user_id',j.user_id).eq('prospect_id',j.prospect_id).maybeSingle()])
 if(c.error||d.error||prior.error||report.error||prior.data?.length||!eligibleConsent(c.data,j,p)||!materiallyValidDraft(d.data,j)||p.website!==j.expected_website)throw new Error('Consent, prior contact, recipient, website or reviewed draft could not be verified.')
 let currentAudit=null
 if(report.data) {
  // Let Postgres compare exact timestamptz, including microseconds -- JS Date loses precision.
  const audit=await db!.from('website_analyses').select('id,user_id,prospect_id,website_url,analysis_status').eq('id',report.data.audit_id).eq('user_id',j.user_id).eq('prospect_id',j.prospect_id).eq('updated_at',report.data.audit_updated_at).maybeSingle()
  if(audit.error)throw new Error('Could not verify the current attachment audit.')
  currentAudit=audit.data
 }
 const attachment=await validateReviewedPackage({job:j,draft:d.data!,lead:p,report:report.data,currentAudit})
 return {p,d:d.data!,attachment}
}
async function runSend(j:Job) {
 let prepared:Awaited<ReturnType<typeof readSend>>
 try {prepared=await readSend(j)}catch{await updateJob(j,'blocked',{reason:'Verified active opt-in and unchanged reviewed draft are required; no message sent.'});return}
 const body=buildWorkerPayload(j,prepared.d,prepared.attachment)
 // Dispatch only the immutable, reviewed draft linked to a verified owner and live consent.
 // Never retry after an ambiguous provider response: unique mailbox reservation remains.
 let response:Response
 try {
   response=await handleOutreach(new Request(base+'/internal-worker',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}),{userId:j.user_id,client:db!,authorizeSend:async()=>{try{await readSend(j);return true}catch{return false}}})
 }catch {await updateJob(j,'uncertain',{reason:'Sending outcome uncertain; do not retry without provider reconciliation.'});return}
 let out:any
 try {out=await response.json()}catch{await updateJob(j,'uncertain',{reason:'Sending outcome could not be verified; do not retry.'});return}
 const sent=out.results?.[0]
 if(response.ok&&sent?.status==='sent'){
   const {error}=await db!.from('email_drafts').update({status:'sent'}).eq('id',j.draft_id!).eq('user_id',j.user_id).eq('status','approved')
   await updateJob(j,'completed',{status:'sent',tracking_warning:!!error||!!sent.tracking_error})
 }else if(response.status>=500){await updateJob(j,'uncertain',{reason:'Send service returned an error; reconcile provider before any further contact.'})}
 else await updateJob(j,'blocked',{reason:String(sent?.error??out.error??'Sending withheld by AOID.').slice(0,250),status:sent?.status??'withheld'})
}
Deno.serve(async(req)=>{
 if(req.method!=='POST')return json({error:'Method not allowed'},405)
 if(!db)return json({error:'Worker unavailable'},503)
 try {
  const len=Number(req.headers.get('content-length')??'0'); if(len>1024)return json({error:'Invalid job'},400)
  const reader=req.body?.getReader(); if(!reader)return json({error:'Invalid job'},400)
  const decoder=new TextDecoder();let input='',bytes=0
  while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>1024){await reader.cancel();return json({error:'Invalid job'},400)}input+=decoder.decode(part.value,{stream:true})}
  const body=JSON.parse(input+decoder.decode())
  if(typeof body.job_id!=='string'||!uuid.test(body.job_id)||typeof body.token!=='string'||!/^[0-9a-f]{64}$/i.test(body.token))return json({error:'Invalid job'},401)
  const {data,error}=await db.rpc('aoid_worker_claim',{p_job:body.job_id,p_token:body.token})
  if(error||!Array.isArray(data)||data.length!==1)return json({error:'Job not authorized or already claimed'},401)
  const j=data[0] as Job
  try{
   if(j.kind==='audit')await runAudit(j)
   else if(j.kind==='send')await runSend(j)
   else throw new Error('Invalid job kind.')
   return json({job_id:j.id,processed:true})
  }catch(e){
   await updateJob(j,j.kind==='send'?'uncertain':'failed',{reason:j.kind==='send'?'Send outcome uncertain; do not retry automatically.':String(e instanceof Error?e.message:'Audit failed').slice(0,250)})
   return json({job_id:j.id,processed:false},502)
  }
 }catch{return json({error:'Worker request unavailable'},400)}
})
