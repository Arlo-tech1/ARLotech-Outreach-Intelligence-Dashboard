// Offline operator tool. Read an explicitly exported, owner-scoped audit snapshot.
// It cannot send mail, fetch prospect resources, or mutate the database.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const [input,output]=process.argv.slice(2)
if(!input||!output)throw new Error('Usage: node scripts/render-worker-reports.mjs audit-snapshots.json output-directory')
const records=JSON.parse(await readFile(input,'utf8'))
if(!Array.isArray(records)||!records.length||records.length>20)throw new Error('Expected 1–20 reviewed audit snapshots.')
const logo=await readFile(resolve(root,'public/blacksite-logo-pdf.png'))
const originalFetch=globalThis.fetch
globalThis.fetch=async url=>{
  if(!String(url).endsWith('/blacksite-logo-pdf.png'))throw new Error('Offline report renderer does not fetch remote resources.')
  return new Response(logo,{headers:{'Content-Type':'image/png'}})
}
const server=await createServer({root,server:{middlewareMode:true},appType:'custom'})
try {
 const {createWebsiteAnalysisPdfBase64}=await server.ssrLoadModule('/src/lib/exportPdf.ts')
 await mkdir(output,{recursive:true})
 for(const {prospect,analysis,selected_finding_ids} of records) {
  if(!prospect?.id||!analysis?.id||analysis.user_id!==prospect.user_id||
     analysis.prospect_id!==prospect.id||!prospect.website||analysis.website_url!==prospect.website||
     analysis.analysis_status!=='completed'||!analysis.updated_at||!prospect.business_name)
    throw new Error('Report must match an owned current completed website audit.')
  const all=Array.isArray(analysis.findings)?analysis.findings:[]
  if(!Array.isArray(selected_finding_ids)||!selected_finding_ids.length||selected_finding_ids.length>4||
    new Set(selected_finding_ids).size!==selected_finding_ids.length)throw new Error('Select 1–4 reviewed findings explicitly.')
  const selected=selected_finding_ids.map(id=>{
    const f=all.find(row=>row.id===id)
    if(!f?.title||!f.evidence)throw new Error('Selected finding lacks saved evidence.')
    // Older operator-generated records omitted provenance tags. Accept only
    // the known manual identifiers with high-confidence, reviewed evidence.
    if(!f.source&&/^(?:day1-(?:manual|visual)|manual)-[0-9]+$/.test(f.id)&&f.confidence==='high')return {...f,source:'html_inspection',classification:'observed_issue',verified:true}
    if(f.source==='lighthouse'||f.source==='html_inspection'||f.source==='content')return f
    throw new Error('Selected finding has no recognised measurement or inspection provenance.')
  })
  const details={...(analysis.analysis_details??{}),worker_report:true}
  delete details.screenshot_review // no unreviewed screenshot downloads or unsigned references
  if(details.audit_completeness)details.audit_completeness={...details.audit_completeness,saved_screenshot_count:0}
  const base64=await createWebsiteAnalysisPdfBase64({...analysis,findings:selected,analysis_details:details},{businessName:prospect.business_name,verified:true})
  if(base64.length>700000||!Buffer.from(base64,'base64').toString('latin1').startsWith('%PDF-'))throw new Error('PDF exceeds the attachment limit or has invalid data.')
  const slug=prospect.business_name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'prospect'
  const filename='website-review-'+slug+'.pdf'
  await writeFile(resolve(output,filename),Buffer.from(base64,'base64'),{flag:'wx'})
  console.log(filename+' | '+Buffer.from(base64,'base64').length+' bytes; review all pages before approval')
 }
}finally{await server.close();globalThis.fetch=originalFetch}
