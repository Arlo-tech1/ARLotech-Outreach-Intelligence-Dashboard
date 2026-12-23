-- Avoid pg_net's shared request queue: direct one-use dispatch from the authorized operator only.
-- The first migration introduced pg_net and the enqueue function; no jobs were dispatched.
drop function public.aoid_worker_enqueue(uuid,uuid,text,uuid);
drop extension pg_net;
create function public.aoid_worker_prepare(p_owner uuid,p_prospect uuid,p_kind text,p_draft uuid default null)
returns table(prepared_id uuid, one_time_token text) language plpgsql security invoker set search_path = '' as $$
declare
  cfg public.aoid_worker_control%rowtype;
  lead public.prospects%rowtype;
  draft public.email_drafts%rowtype;
  consent public.aoid_worker_consents%rowtype;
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
  -- Directly return one-use token to the authorized database operator only.
  return query select job_id,token;
end $$;

revoke all on function public.aoid_worker_prepare(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.aoid_worker_prepare(uuid,uuid,text,uuid) to service_role;
