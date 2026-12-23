import {describe,it,expect} from 'vitest'
import {sameWebsite,extractMetrics,unifiedTechnical,eligibleConsent,materiallyValidDraft,draftDigestInput} from './policy'
const job={user_id:'owner',prospect_id:'lead',consent_id:'consent',draft_id:'draft',recipient_email:'info@example.com'}
const lead={email:'info@example.com',status:'New',do_not_contact:false}
const consent={id:'consent',user_id:'owner',prospect_id:'lead',recipient_email:'info@example.com',scope:'arlotech_audit_marketing',source:'Explicit opt-in form',evidence:'Submitted optional marketing consent explicitly.',opt_in_at:'2026-12-01',verified_at:'2026-12-02',revoked_at:null}
const draft={id:'draft',user_id:'owner',prospect_id:'lead',status:'approved',approved_at:'2026-12-03',subject:'Website improvement',body:'Thanks for requesting an audit.'}
describe('restricted AOID worker',()=>{
  it('does not allow cross-domain PageSpeed results or credentials embedded in URLs',()=>{
    expect(sameWebsite('https://www.example.com','https://example.com/')).toBe(true)
    expect(sameWebsite('https://example.com','https://unrelated.com')).toBe(false)
    expect(sameWebsite('https://user:pass@example.com','https://example.com')).toBe(false)
  })
  it('requires actual complete PageSpeed category scores and correct domain',()=>{
    const lr={finalDisplayedUrl:'https://example.com/',categories:{performance:{score:.5},seo:{score:.8},accessibility:{score:.9},'best-practices':{score:1}}}
    expect(extractMetrics({lighthouseResult:lr},'https://example.com').scores.performance).toBe(50)
    expect(()=>extractMetrics({lighthouseResult:{...lr,finalDisplayedUrl:'https://another.com/'}},'https://example.com')).toThrow()
    expect(()=>extractMetrics({lighthouseResult:{...lr,categories:{}}},'https://example.com')).toThrow()
  })
  it('does not invent missing visual score; uses the current weighted method',()=>{
    const result=unifiedTechnical({performance:50,seo:80,accessibility:90,'best-practices':100})
    expect(result.breakdown.visual_design.score).toBeNull()
    expect(result.provisional).toBe(true)
    expect(result.score).toBe(78)
  })
  it('withholds unverified, revoked, wrong owner, wrong recipient or future opt-in',()=>{
    const now=Date.parse('2026-12-24')
    expect(eligibleConsent(consent,job,lead,now)).toBe(true)
    for(const c of [null,{...consent,revoked_at:'2026-12-23'},{...consent,user_id:'other'},{...consent,recipient_email:'not-the-same@example.com'},{...consent,opt_in_at:'2027-01-01'},{...consent,evidence:''}])expect(eligibleConsent(c,job,lead,now)).toBe(false)
    expect(eligibleConsent(consent,job,{...lead,do_not_contact:true},now)).toBe(false)
    expect(eligibleConsent(consent,job,{...lead,email:'other@example.com'},now)).toBe(false)
  })
  it('requires a reviewed exact owned draft, and rejects access excuses and placeholders',()=>{
    expect(materiallyValidDraft(draft,job)).toBe(true)
    expect(materiallyValidDraft({...draft,status:'draft'},job)).toBe(false)
    expect(materiallyValidDraft({...draft,body:"I cannot access the audit."},job)).toBe(false)
    expect(materiallyValidDraft({...draft,prospect_id:'another'},job)).toBe(false)
    expect(draftDigestInput(draft.subject,draft.body)).not.toBe(draftDigestInput(draft.subject,draft.body+' changed'))
  })
})
