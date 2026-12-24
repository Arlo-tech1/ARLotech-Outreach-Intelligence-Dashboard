import {describe,it,expect} from 'vitest'
import jsPDF from 'jspdf'
import {buildWorkerPayload,composeReviewedDigest,canonicalAuditVersion,sha256,isValidPdf,validateReviewedPackage,MAX_REPORT_BASE64} from './report'
const draft={id:'draft',website_analysis_id:'audit',subject:'Website improvement',body:'I have included a website review.',campaign_id:null}
const lead={business_name:'Fictitious Example',website:'https://example.com/'}
const audit={id:'audit',user_id:'owner',prospect_id:'prospect',website_url:lead.website,analysis_status:'completed'}
const job={id:'job',user_id:'owner',prospect_id:'prospect',draft_id:'draft',recipient_email:'info@example.com',expected_website:lead.website,reviewed_digest:''}
async function fixture() {
  const pdf=new jsPDF();pdf.text('Fictitious Example | website review',15,15)
  const content_base64=Buffer.from(pdf.output('arraybuffer')).toString('base64')
  const report={id:'report',user_id:'owner',prospect_id:'prospect',draft_id:'draft',audit_id:'audit',audit_updated_at:'2026-12-24T11:01:00.123456+00:00',
    business_name:lead.business_name,website_url:lead.website,filename:'website-review-example.pdf',content_base64,content_sha256:await sha256(content_base64),
    reviewed_draft_digest:await sha256(composeReviewedDigest(draft.subject,draft.body)),reviewed_at:'2026-12-24T11:02:00Z'}
  return {job:{...job,reviewed_digest:await sha256(composeReviewedDigest(draft.subject,draft.body,report))},draft,lead,report,currentAudit:audit,now:Date.parse('2026-12-24T12:00:00Z')}
}
describe('reviewed PDF first-contact package (mock only)',()=>{
  it('sends only exact verified PDF bytes and enables report-capable format',async()=>{
    const f=await fixture()
    const attachment=await validateReviewedPackage(f)
    expect(attachment).toEqual({filename:f.report.filename,content:f.report.content_base64})
    const outgoing=buildWorkerPayload(f.job,f.draft,attachment)
    expect(outgoing.minimalFormat).toBe(false)
    expect(outgoing.emails[0].attachment).toEqual(attachment)
    expect(outgoing.emails[0].expected_recipient).toBe('info@example.com')
  })
  it('retains plain text when no PDF was reviewed or claimed',async()=>{
    const d={...draft,body:'Would a review be useful?'}
    const j={...job,reviewed_digest:await sha256(composeReviewedDigest(d.subject,d.body))}
    expect(await validateReviewedPackage({job:j,draft:d,lead,report:null,currentAudit:null})).toBeNull()
    expect(buildWorkerPayload(j,d,null)).toMatchObject({minimalFormat:true})
    const f=await fixture()
    await expect(validateReviewedPackage({...f,report:null})).rejects.toThrow()
  })
  it('rejects changed bytes, filename, subject, body, website, wrong owner or changed version before dispatch',async()=>{
    const f=await fixture()
    const reportChanges=[{content_base64:'A'.repeat(128)},{filename:'different.pdf'},{user_id:'other'},{prospect_id:'other'},
      {draft_id:'other'},{audit_id:'other'},{business_name:'Wrong Company'},{website_url:'https://other.example/'},{reviewed_at:'2027-01-01'},
      {audit_updated_at:'2026-12-24T11:01:00.123457+00:00'}]
    for(const change of reportChanges)await expect(validateReviewedPackage({...f,report:{...f.report,...change}})).rejects.toThrow()
    await expect(validateReviewedPackage({...f,draft:{...draft,body:'Changed'}})).rejects.toThrow()
    await expect(validateReviewedPackage({...f,draft:{...draft,subject:'Changed'}})).rejects.toThrow()
    await expect(validateReviewedPackage({...f,lead:{...lead,website:null}})).rejects.toThrow()
    await expect(validateReviewedPackage({...f,currentAudit:null})).rejects.toThrow()
    await expect(validateReviewedPackage({...f,currentAudit:{...audit,analysis_status:'pending'}})).rejects.toThrow()
  })
  it('rejects malformed and oversized PDF and active PDF actions',async()=>{
    expect(isValidPdf((await fixture()).report.content_base64)).toBe(true)
    expect(isValidPdf('A'.repeat(MAX_REPORT_BASE64+4))).toBe(false)
    expect(isValidPdf(Buffer.from('%PDF-1.7 /JavaScript evil %%EOF').toString('base64'))).toBe(false)
    expect(isValidPdf(Buffer.from('not a PDF'.repeat(8)).toString('base64'))).toBe(false)
  })
  it('preserves exact audit microseconds and UTC representation',()=>{
    expect(canonicalAuditVersion('2026-12-24T11:01:00.12+00:00')).toBe('2026-12-24T11:01:00.120000Z')
    expect(canonicalAuditVersion('2026-12-24T11:01:00Z')).toBe('2026-12-24T11:01:00.000000Z')
    expect(()=>canonicalAuditVersion('2026-12-24T11:01:00+01:00')).toThrow()
  })
})
