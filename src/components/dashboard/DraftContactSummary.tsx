import { researchedBusinessEmail } from '@/lib/publicEmailResearch'

interface DraftContactSummaryProps {
  prospect: { email: string | null; notes: string | null }
}

// A read-only summary of the address that will be used for outreach.
export function DraftContactSummary({ prospect }: DraftContactSummaryProps) {
  const publicEmail = researchedBusinessEmail(prospect.notes)
  const sendingEmail = prospect.email?.trim() || null

  return (
    <div className="mt-2 min-w-0 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs">
      <div>
        <p className="font-semibold text-slate-700">Public business email (research)</p>
        <p className="mt-0.5 break-all text-sm text-slate-800">{publicEmail || 'None verified'}</p>
      </div>
      <div>
        <p className="font-semibold text-slate-700">Sending address</p>
        <p className="mt-0.5 break-all text-slate-600">{sendingEmail || publicEmail || 'No email available'}</p>
      </div>
      <p className="text-slate-500">Public contact information does not establish consent to receive marketing email.</p>
    </div>
  )
}

