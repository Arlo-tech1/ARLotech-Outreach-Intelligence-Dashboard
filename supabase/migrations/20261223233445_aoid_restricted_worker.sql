-- Owner-scoped, one-use job dispatch. No credentials or service privileges in the browser.
create extension if not exists pg_net with schema extensions;
-- Keep the one-use dispatch token inaccessible to browser-facing database roles.
revoke select on net.http_request_queue from public, anon, authenticated;
create table public.aoid_worker_control (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  enabled boolean not null default false,
  sending_enabled boolean not null default false,
  daily_send_limit integer not null default 20 check (daily_send_limit between 0 and 20),
  created_at timestamptz not null default now()
);
create table public.aoid_worker_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  prospect_id uuid not null references public.prospects(id) on delete cascade,
  recipient_email text not null check (recipient_email = lower(trim(recipient_email))),
  opt_in_at timestamptz not null,
  source text not null check (length(trim(source)) >= 8),
  evidence text not null check (length(trim(evidence)) >= 20),
  scope text not null check (scope = 'arlotech_audit_marketing'),
  verified_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (user_id, prospect_id, recipient_email)
);
create table public.aoid_worker_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  prospect_id uuid not null references public.prospects(id) on delete cascade,
  kind text not null check (kind in ('audit','send')),
  draft_id uuid references public.email_drafts(id) on delete set null,
  consent_id uuid references public.aoid_worker_consents(id) on delete set null,
  recipient_email text,
  expected_website text,
  reviewed_digest text,
  state text not null default 'queued' check (state in ('queued','running','completed','blocked','failed','uncertain')),
  token_hash bytea,
  token_expires_at timestamptz not null default now() + interval '3 minutes',
  request_id bigint,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  check ((kind='audit' and draft_id is null and consent_id is null and recipient_email is null and expected_website is not null)
      or (kind='send' and recipient_email is not null and reviewed_digest is not null))
);
create unique index aoid_worker_one_send_per_mailbox on public.aoid_worker_jobs(user_id,recipient_email) where kind='send';
create unique index aoid_worker_active_audit on public.aoid_worker_jobs(user_id,prospect_id) where kind='audit' and state in ('queued','running','uncertain');
create index aoid_worker_job_owner_created on public.aoid_worker_jobs(user_id,created_at);
alter table public.aoid_worker_control enable row level security;
alter table public.aoid_worker_consents enable row level security;
alter table public.aoid_worker_jobs enable row level security;
revoke all on public.aoid_worker_control, public.aoid_worker_consents, public.aoid_worker_jobs from public, anon, authenticated;
grant select,insert,update,delete on public.aoid_worker_control, public.aoid_worker_consents, public.aoid_worker_jobs to service_role;
-- RLS deliberately denies browser access. The postgres-management connection or service role can dispatch.
-- Exact reviewed content hash prevents edits after approval. No email data or token is returned.
create function public.aoid_worker_enqueue(p_owner uuid,p_prospect uuid,p_kind text,p_draft uuid default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  cfg public.aoid_worker_control%rowtype;
  lead public.prospects%rowtype;
  draft public.email_drafts%rowtype;
  consent public.aoid_worker_consents%rowtype;
  token text;
  job_id uuid;
  request bigint;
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
    if nullif(trim(draft.subject),'') is null or nullif(trim(draft.body),'') is null then raise exception 'Empty draft'; end if;
    if exists(select 1 from public.email_messages where user_id=p_owner and direction='outbound' and lower(trim(recipient_email))=lower(trim(lead.email))) then raise exception 'Recipient already contacted'; end if;
    if exists(select 1 from public.suppression_list where user_id=p_owner and lower(normalized_email)=lower(trim(lead.email))) then raise exception 'Recipient suppressed'; end if;
    window_start := date_trunc('day',now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos';
    if (select count(*) from public.aoid_worker_jobs where user_id=p_owner and kind='send' and created_at>=window_start) >= cfg.daily_send_limit then raise exception 'Daily worker send cap reached'; end if;
    digest := encode(extensions.digest(convert_to(draft.subject || chr(31) || draft.body,'UTF8'),'sha256'),'hex');
  else raise exception 'Unknown worker job'; end if;
  token := encode(extensions.gen_random_bytes(32),'hex');
  insert into public.aoid_worker_jobs(user_id,prospect_id,kind,draft_id,consent_id,recipient_email,expected_website,reviewed_digest,token_hash)
  values(p_owner,p_prospect,p_kind,case when p_kind='send' then p_draft end,consent.id,
    case when p_kind='send' then lower(trim(lead.email)) end,lead.website,digest,extensions.digest(convert_to(token,'UTF8'),'sha256'))
  returning id into job_id;
  -- The one-use token is transmitted only by an internal database HTTP request and expires quickly.
  select net.http_post(url:='https://vfgaqyatzyrsdjdsejie.supabase.co/functions/v1/aoid-worker',
    headers:=jsonb_build_object('Content-Type','application/json'), body:=jsonb_build_object('job_id',job_id,'token',token), timeout_milliseconds:=120000) into request;
  update public.aoid_worker_jobs set request_id=request where id=job_id;
  return job_id;
end $$;
create function public.aoid_worker_claim(p_job uuid,p_token text)
returns table(id uuid,user_id uuid,prospect_id uuid,kind text,draft_id uuid,consent_id uuid,recipient_email text,expected_website text,reviewed_digest text)
language sql security invoker set search_path = '' as $$
  update public.aoid_worker_jobs j set state='running',token_hash=null,started_at=now()
   where j.id=p_job and j.state='queued' and j.token_expires_at>now()
     and length(p_token)=64 and j.token_hash=extensions.digest(convert_to(p_token,'UTF8'),'sha256')
     and exists(select 1 from public.aoid_worker_control c where c.user_id=j.user_id and c.enabled and (j.kind='audit' or c.sending_enabled))
   returning j.id,j.user_id,j.prospect_id,j.kind,j.draft_id,j.consent_id,j.recipient_email,j.expected_website,j.reviewed_digest;
$$;
revoke all on function public.aoid_worker_enqueue(uuid,uuid,text,uuid),public.aoid_worker_claim(uuid,text) from public,anon,authenticated;
grant execute on function public.aoid_worker_enqueue(uuid,uuid,text,uuid),public.aoid_worker_claim(uuid,text) to service_role;
