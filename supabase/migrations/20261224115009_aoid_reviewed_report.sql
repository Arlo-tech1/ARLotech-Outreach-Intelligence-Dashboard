-- Private, operator-reviewed audit report bytes. No public URL or client access.
create table public.aoid_worker_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  prospect_id uuid not null references public.prospects(id) on delete cascade,
  draft_id uuid not null unique references public.email_drafts(id) on delete cascade,
  audit_id uuid not null references public.website_analyses(id) on delete cascade,
  audit_updated_at timestamptz not null,
  business_name text not null check (length(trim(business_name)) > 0),
  website_url text not null check (website_url ~* '^https?://'),
  filename text not null check (filename ~* '^[a-z0-9][a-z0-9._-]{0,100}[.]pdf$'),
  content_base64 text not null check (
    length(content_base64) between 32 and 700000
    and length(content_base64) % 4 = 0
    and content_base64 ~ '^[A-Za-z0-9+/]+={0,2}$'
  ),
  content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
  reviewed_draft_digest text not null check (reviewed_draft_digest ~ '^[a-f0-9]{64}$'),
  reviewed_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.aoid_worker_reports enable row level security;
revoke all on public.aoid_worker_reports from public,anon,authenticated;
grant select,insert,update,delete on public.aoid_worker_reports to service_role;
create index aoid_worker_reports_owner on public.aoid_worker_reports(user_id,prospect_id);

create or replace function public.aoid_worker_prepare(p_owner uuid,p_prospect uuid,p_kind text,p_draft uuid default null)
returns table(prepared_id uuid, one_time_token text) language plpgsql security invoker set search_path = '' as $$
declare
  cfg public.aoid_worker_control%rowtype;
  lead public.prospects%rowtype;
  draft public.email_drafts%rowtype;
  consent public.aoid_worker_consents%rowtype;
  report public.aoid_worker_reports%rowtype;
  token text;
  job_id uuid;
  digest text;
  window_start timestamptz;
begin
  select * into cfg from public.aoid_worker_control where user_id=p_owner for update;
  if not found or not cfg.enabled then raise exception 'Worker disabled'; end if;
  select * into lead from public.prospects where id=p_prospect and user_id=p_owner;
  if not found then raise exception 'Prospect not owned by worker account'; end if;
  if p_kind='audit' then
    if p_draft is not null or nullif(trim(lead.website),'') is null then raise exception 'Audit needs an owned website'; end if;
    if (select count(*) from public.aoid_worker_jobs where user_id=p_owner and kind='audit' and created_at > now()-interval '24 hours') >= 20 then raise exception 'Audit daily cap reached'; end if;
  elsif p_kind='send' then
    if not cfg.sending_enabled or cfg.daily_send_limit=0 then raise exception 'Worker sending disabled'; end if;
    if lead.do_not_contact or lead.status='Do Not Contact' or nullif(trim(lead.email),'') is null then raise exception 'Recipient cannot be contacted'; end if;
    select * into consent from public.aoid_worker_consents where user_id=p_owner and prospect_id=p_prospect
      and recipient_email=lower(trim(lead.email)) and revoked_at is null and opt_in_at<=now() and verified_at<=now()
      and scope='arlotech_audit_marketing';
    if not found then raise exception 'Documented opt-in required'; end if;
    select * into draft from public.email_drafts where id=p_draft and user_id=p_owner and prospect_id=p_prospect and status='approved' and approved_at is not null;
    if not found then raise exception 'Reviewed and approved draft required'; end if;
    if nullif(trim(draft.subject),'') is null or nullif(trim(draft.body),'') is null or position(chr(31) in draft.subject)>0 or position(chr(31) in draft.body)>0 then raise exception 'Empty draft'; end if;
    if exists(select 1 from public.email_messages where user_id=p_owner and direction='outbound' and lower(trim(recipient_email))=lower(trim(lead.email))) then raise exception 'Recipient already contacted'; end if;
    if exists(select 1 from public.suppression_list where user_id=p_owner and lower(normalized_email)=lower(trim(lead.email))) then raise exception 'Recipient suppressed'; end if;
    window_start := date_trunc('day',now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos';
    if (select count(*) from public.aoid_worker_jobs where user_id=p_owner and kind='send' and created_at>=window_start) >= cfg.daily_send_limit then raise exception 'Daily worker send cap reached'; end if;
    digest := encode(extensions.digest(convert_to(draft.subject || chr(31) || draft.body,'UTF8'),'sha256'),'hex');
    -- A stored report is optional for a plain-text introduction, but it must
    -- match the current owned draft, business, exact website and audit version.
    select * into report from public.aoid_worker_reports where draft_id=draft.id;
    if found then
      if report.user_id<>p_owner or report.prospect_id<>p_prospect
        or lead.website is null or report.website_url<>lead.website
        or report.business_name<>lead.business_name
        or position(chr(31) in report.business_name)>0 or position(chr(31) in report.website_url)>0
        or report.audit_id is distinct from draft.website_analysis_id
        or report.reviewed_draft_digest<>digest or report.reviewed_at>now()
        or report.content_sha256<>encode(extensions.digest(convert_to(report.content_base64,'UTF8'),'sha256'),'hex')
        or not exists (select 1 from public.website_analyses a where a.id=report.audit_id
          and a.user_id=p_owner and a.prospect_id=p_prospect and a.website_url=lead.website
          and a.updated_at=report.audit_updated_at and a.analysis_status='completed')
      then raise exception 'Reviewed report no longer matches the current audit and draft'; end if;
      digest := encode(extensions.digest(convert_to(draft.subject || chr(31) || draft.body || chr(31) ||
        report.id::text || chr(31) || report.filename || chr(31) || report.content_sha256 || chr(31) ||
        report.audit_id::text || chr(31) || to_char(report.audit_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || chr(31) || report.business_name || chr(31) || report.website_url,'UTF8'),'sha256'),'hex');
    end if;

  else raise exception 'Unknown worker job'; end if;
  token := encode(extensions.gen_random_bytes(32),'hex');
  insert into public.aoid_worker_jobs(user_id,prospect_id,kind,draft_id,consent_id,recipient_email,expected_website,reviewed_digest,token_hash)
  values(p_owner,p_prospect,p_kind,case when p_kind='send' then p_draft end,consent.id,
    case when p_kind='send' then lower(trim(lead.email)) end,lead.website,digest,extensions.digest(convert_to(token,'UTF8'),'sha256'))
  returning id into job_id;
  -- Directly return one-use token to the authorized database operator only.
  return query select job_id,token;
end $$;

revoke all on function public.aoid_worker_prepare(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.aoid_worker_prepare(uuid,uuid,text,uuid) to service_role;
