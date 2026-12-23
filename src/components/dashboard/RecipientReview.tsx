import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, ChevronDown, ShieldCheck } from 'lucide-react'
import { recipientIssue, reviewAddressList } from '@/lib/recipientReview'

type Contact = { id: string; business_name: string; email: string | null; website: string | null }

export function RecipientReview({ contacts, onReview }: { contacts: Contact[]; onReview: () => void }) {
  const [show, setShow] = useState<'blocked' | 'review' | null>(null)
  if (!contacts.length) return null
  const groups = reviewAddressList(contacts)
  const reviewCount = groups.clear.length + groups.review.length
  const selected = show && groups[show]
  return <section className="work-panel recipient-check" aria-label="Recipient checks">
    <div className="work-heading">
      <div>
        <h2 className="flex items-center gap-2"><ShieldCheck size={18}/>Recipient checks</h2>
        <p>{contacts.length} new prospects with an email and a saved audit. These checks cannot verify a mailbox.</p>
      </div>
      <button type="button" className="work-quiet" disabled={!reviewCount} onClick={onReview}>
        Review {reviewCount} {reviewCount === 1 ? 'prospect' : 'prospects'} <ArrowUpRight size={15}/>
      </button>
    </div>
    <div className="address-groups">
      <div><strong>{groups.clear.length}</strong>No flags</div>
      {(['review', 'blocked'] as const).map(key =>
        <button key={key} data-kind={key} type="button" disabled={!groups[key].length}
          aria-expanded={show === key} onClick={() => setShow(show === key ? null : key)}>
          <strong>{groups[key].length}</strong>{key === 'review' ? 'Check domain' : 'Blocked'}
          <ChevronDown className={show === key ? 'rotate-180' : ''} size={14}/>
        </button>)}
    </div>
    {show && selected && <div className="mt-3">
      <small>{show === 'blocked' ? 'Excluded from outreach. Open a prospect to correct its address.' :
        'The email and website use different domains. Check the contact page before sending.'}</small>
      {selected.map(p => <Link className="address-fix" key={p.id} to={'/prospects/' + p.id}>
        <span><strong>{p.business_name}</strong><small>{p.email}</small></span>
        <span>{show === 'blocked' ? recipientIssue(p.email) : p.website?.split('/').slice(0,3).join('/')}</span>
        <ArrowUpRight size={16}/>
      </Link>)}
    </div>}
  </section>
}
