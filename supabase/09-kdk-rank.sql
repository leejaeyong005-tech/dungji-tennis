-- KDK 순위 기준에 '승수 → 승률 → 게임 득실'(wins_rate_diff) 추가하고 기본값으로
alter table public.settings drop constraint if exists settings_kdk_rank_check;
alter table public.settings add constraint settings_kdk_rank_check check (kdk_rank in ('wins_rate_diff', 'wins_diff', 'diff', 'rate'));
alter table public.settings alter column kdk_rank set default 'wins_rate_diff';
update public.settings set kdk_rank = 'wins_rate_diff' where id = 1;
select kdk_rank from public.settings where id = 1;
