export const MAX_REPORT_BASE64 = 700_000
export const REPORT_CLAIM = /your website review is attached|please see the attached|attached\s+pdf|(?:attached|attaching)\b.{0,50}\b(?:pdf|website review|website report)\b|\b(?:pdf|website review|website report)\b.{0,50}\b(?:attached|attaching)\b|\bincluded\b.{0,50}\b(?:pdf|website review|website report)\b/i
const SEP='\x1f'
type Report = {
  id:string;user_id:string;prospect_id:string;draft_id:string;audit_id:string;
  audit_updated_at:string;business_name:string;website_url:string;filename:string;
  content_base64:string;content_sha256:string;reviewed_draft_digest:string;reviewed_at:string;
}
export async function sha256(s:string) {
  const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))
  return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')
}
export function canonicalAuditVersion(value:string) {
  const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value)
  if(!match)throw new Error('Invalid UTC audit version.')
  return match[1]+'.'+(match[2]??'').padEnd(6,'0')+'Z'
}
export function composeReviewedDigest(subject:string,body:string,report?:Pick<Report,'id'|'filename'|'content_sha256'|'audit_id'|'audit_updated_at'|'business_name'|'website_url'>|null) {
  const parts=[subject,body,...(report?[report.id,report.filename,report.content_sha256,report.audit_id,canonicalAuditVersion(report.audit_updated_at),report.business_name,report.website_url]:[])]
  if(parts.some(p=>p.includes(SEP)))throw new Error('Invalid review separator.')
  return parts.join(SEP)
}
export function isValidPdf(content:string) {
  if(typeof content!=='string'||content.length<32||content.length>MAX_REPORT_BASE64||content.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(content))return false
  try {
    const bytes=atob(content)
    return bytes.startsWith('%PDF-') && /%%EOF\s*$/.test(bytes.slice(-256)) && !/\/(?:JavaScript|JS|Launch|EmbeddedFile)\b/.test(bytes)
  }catch{return false}
}
export async function validateReviewedPackage({job,draft,lead,report,currentAudit,now=Date.now()}:{
  job:any;draft:any;lead:any;report:Report|null;currentAudit:any;now?:number
}) {
  const basic=await sha256(composeReviewedDigest(draft.subject,draft.body))
  if(!report) {
    if(REPORT_CLAIM.test(draft.body)||basic!==job.reviewed_digest)throw new Error('Missing reviewed website report.')
    return null
  }
  if(report.user_id!==job.user_id||report.prospect_id!==job.prospect_id||report.draft_id!==job.draft_id||
      report.audit_id!==draft.website_analysis_id||report.business_name!==lead.business_name||
      !lead.website||report.website_url!==lead.website||report.website_url!==job.expected_website||
      !currentAudit||currentAudit.id!==report.audit_id||currentAudit.user_id!==job.user_id||
      currentAudit.prospect_id!==job.prospect_id||currentAudit.website_url!==lead.website||currentAudit.analysis_status!=='completed'||
      !Number.isFinite(Date.parse(report.reviewed_at))||Date.parse(report.reviewed_at)>now||
      report.reviewed_draft_digest!==basic||
      !/^[a-z0-9][a-z0-9._-]{0,100}\.pdf$/i.test(report.filename)||!isValidPdf(report.content_base64)||
      await sha256(report.content_base64)!==report.content_sha256||
      await sha256(composeReviewedDigest(draft.subject,draft.body,report))!==job.reviewed_digest
  )throw new Error('Website report does not match the reviewed prospect, current audit, or message.')
  return {filename:report.filename,content:report.content_base64}
}
export function buildWorkerPayload(job:any,draft:any,attachment:{filename:string;content:string}|null) {
  return {batchId:job.id,complianceConfirmed:true,minimalFormat:!attachment,emails:[{
    prospect_id:job.prospect_id,campaign_id:draft.campaign_id,expected_recipient:job.recipient_email,
    subject:draft.subject,body:draft.body,...(attachment?{attachment}:{})
  }]}
}
