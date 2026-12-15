-- Website analytics: how long people are active on each page (home, map, game, ...).
--
-- Run once in the Supabase SQL editor. Until it exists the website simply records nothing.
--
-- Privacy: no cookies or browser storage, no account, IP address, browser string or location.
-- view_id and visit_id are random numbers made up in the page and forgotten when it is closed,
-- so a returning visitor can't be recognised.
--
-- The website can only add to its own rows through log_page_time(); it can't read anything back.
-- Read the results in the SQL editor:  select * from page_time_daily;

create table if not exists public.page_time (
  view_id        uuid primary key,          -- one page opened once
  visit_id       uuid not null,             -- the pages opened without reloading the tab
  page           text not null,
  device         text not null,
  started_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  active_seconds integer not null default 0, -- in view, and used within the last 30 seconds
  open_seconds   integer not null default 0, -- in view, used or not
  actions        integer not null default 0  -- clicks, taps and key presses
);

create index if not exists page_time_started_at_idx on public.page_time (started_at);

alter table public.page_time enable row level security; -- (no policies: closed to the website)
revoke all on public.page_time from anon, authenticated;

create or replace function public.log_page_time(
  p_view_id uuid,
  p_visit_id uuid,
  p_page text,
  p_device text,
  p_active integer,
  p_open integer,
  p_actions integer
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.page_time as t (view_id, visit_id, page, device, active_seconds, open_seconds, actions)
  select p_view_id, p_visit_id, p_page, p_device,
         least(greatest(p_active, 0), 86400),
         least(greatest(p_open, 0), 86400),
         least(greatest(p_actions, 0), 100000)
  where p_page ~ '^/[a-z0-9/_-]{0,60}$'
    and p_device in ('phone', 'computer')
  on conflict (view_id) do update
    set active_seconds = greatest(t.active_seconds, excluded.active_seconds),
        open_seconds   = greatest(t.open_seconds, excluded.open_seconds),
        actions        = greatest(t.actions, excluded.actions),
        updated_at     = now();
$$;

revoke all on function public.log_page_time(uuid, uuid, text, text, integer, integer, integer) from public;
grant execute on function public.log_page_time(uuid, uuid, text, text, integer, integer, integer) to anon, authenticated;

-- One line per day, page and kind of device (days are Indian time)
create or replace view public.page_time_daily
with (security_invoker = true) as
select (started_at at time zone 'Asia/Kolkata')::date as day,
       page,
       device,
       count(*) as views,
       round(avg(active_seconds)) as avg_active_seconds,
       percentile_cont(0.5) within group (order by active_seconds) as median_active_seconds,
       round(avg(open_seconds)) as avg_open_seconds,
       round(sum(active_seconds) / 60.0, 1) as total_active_minutes,
       round(avg(actions), 1) as avg_actions
from public.page_time
group by 1, 2, 3
order by 1 desc, views desc;

revoke all on public.page_time_daily from anon, authenticated;
