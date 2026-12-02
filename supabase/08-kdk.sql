-- KDK: 대회 탭에서 만드는 개인 복식 리그. 회원 누구나 생성, 대진표 경기만 평소 통계에서 제외
alter table public.events add column if not exists type text not null default 'event';
alter table public.events drop constraint if exists events_type_check;
alter table public.events add constraint events_type_check check (type in ('event', 'kdk'));
alter table public.events add column if not exists config jsonb;
alter table public.events drop constraint if exists events_date_key;   -- 같은 날 KDK 여러 개 허용 (일반 대회 중복은 앱에서 막음)

grant insert (id, date, name, type, config) on public.events to anon, authenticated;
grant update (name, config, deleted_at) on public.events to anon;
drop policy if exists "anyone insert kdk" on public.events;
drop policy if exists "recent edit kdk" on public.events;
create policy "anyone insert kdk" on public.events for insert to anon, authenticated
  with check (type = 'kdk' and deleted_at is null);
create policy "recent edit kdk" on public.events for update to anon, authenticated
  using (type = 'kdk' and public.in_edit_window(created_at)) with check (type = 'kdk' and public.in_edit_window(created_at));

-- 경기: 어느 KDK의 몇 번째 칸인지
alter table public.matches add column if not exists event_id text;
alter table public.matches add column if not exists slot text;
grant insert (id, t, date, type, a, b, sa, sb, note, event_id, slot) on public.matches to anon, authenticated;
create index if not exists matches_event_idx on public.matches (event_id);

-- KDK 규칙 (관리자가 설정 탭에서 변경)
alter table public.settings add column if not exists kdk_rank text not null default 'wins_diff';
alter table public.settings add column if not exists kdk_win int not null default 6;
alter table public.settings add column if not exists kdk_draw boolean not null default true;
alter table public.settings drop constraint if exists settings_kdk_rank_check;
alter table public.settings add constraint settings_kdk_rank_check check (kdk_rank in ('wins_diff', 'diff', 'rate'));
alter table public.settings drop constraint if exists settings_kdk_win_check;
alter table public.settings add constraint settings_kdk_win_check check (kdk_win between 2 and 9);
