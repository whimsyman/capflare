-- Private state only. No exposed tables, permanent cron credentials or browser writes.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema capflare;
revoke all on schema capflare from public, anon, authenticated, service_role;

create table capflare.collector (
  singleton boolean primary key default true check(singleton),
  ticket uuid, issued timestamptz, completed timestamptz, scanned timestamptz,
  attempts bigint not null default 0, successes bigint not null default 0,
  failure text, state jsonb not null default '{}', report jsonb not null default '{}'
);
insert into capflare.collector(singleton) values (true);
create table capflare.history (
  id bigint generated always as identity primary key,
  recorded timestamptz not null default now(),
  samples jsonb not null
);
create index history_age on capflare.history(recorded);
alter table capflare.collector enable row level security;
alter table capflare.history enable row level security;
revoke all on all tables in schema capflare from public, anon, authenticated, service_role;
revoke all on all sequences in schema capflare from public, anon, authenticated, service_role;

-- Tickets are single-use, DB-generated and expire in 90 seconds. The function
-- redeems them atomically. The scheduled command never contains a secret.
create function capflare.run_scan() returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  token uuid := gen_random_uuid();
  request_id bigint;
begin
  update capflare.collector set ticket = token, issued = clock_timestamp(), attempts = attempts+1
  where singleton and (issued is null or issued < now() - interval '90 seconds');
  if not found then return null; end if;
  select net.http_post(
    url := 'https://ktxtutnhtgagjdiuooed.supabase.co/functions/v1/capflare-scan',
    headers := jsonb_build_object('Content-Type','application/json','X-Capflare-Ticket',token),
    body := '{}'::jsonb, timeout_milliseconds := 80000
  ) into request_id;
  return request_id;
end;
$$;
revoke all on function capflare.run_scan() from public, anon, authenticated, service_role;
-- Install the schedule only after the edge function passes a manual run.
