-- Driving game: lets the website read WHERE vehnicate users have driven (from matched_gps_data),
-- without exposing who drove, when, or any raw trace.
--
-- Run once in the Supabase SQL editor. Until it exists, the game falls back to the public
-- imu_events / hexagons tables (only roads with detected events are driveable).
--
-- Privacy: points are snapped to a ~11 m grid and de-duplicated, with no user id, trip id or
-- time, and a box is capped at ~0.05 deg (~5 km). Cells seen fewer than 2 times are left out,
-- so a single trip's start/end (a home or office) doesn't show. Raise the 2 in `having count(*) >= 2` for more privacy.

create or replace function public.game_coverage(
  min_lat double precision,
  max_lat double precision,
  min_lon double precision,
  max_lon double precision
)
returns table (lat double precision, lon double precision)
language sql
stable
security definer
set search_path = public
as $$
  select round(g.matched_lat::numeric, 4)::double precision as lat,
         round(g.matched_lon::numeric, 4)::double precision as lon
  from matched_gps_data g
  where g.matched_lat between min_lat and least(max_lat, min_lat + 0.05)
    and g.matched_lon between min_lon and least(max_lon, min_lon + 0.05)
  group by 1, 2
  having count(*) >= 2
  limit 20000;
$$;

revoke all on function public.game_coverage(double precision, double precision, double precision, double precision) from public;
grant execute on function public.game_coverage(double precision, double precision, double precision, double precision) to anon, authenticated;

-- An index makes the box query fast on a big table:
-- create index if not exists matched_gps_data_lat_lon_idx on matched_gps_data (matched_lat, matched_lon);
