-- 센터 기록 도우미(직원상담·직원회의·직원교육·연간교육계획·노사협의회·운영위원회·사례회의·수급자상담)의 기록을
-- 한 PC 의 data.json 이 아니라 서버(오샘케어 Supabase)에 두어 직원들이 함께 쓰도록 합니다.
--   center_records  모든 기록을 한 표에 담습니다. kind 가 기록의 종류, data 가 그 기록 전체(앱이 쓰는 모양 그대로),
--                   year·period 는 목록·점검용으로 따로 꺼내 둔 칸입니다.
-- 반드시 osamcare.com 프로젝트(OSAM, lvscywppavapsnxzflyq)의 SQL Editor 에서 실행하세요. (여러 번 실행해도 안전)
-- 서류정리 도구는 서비스 키로 읽고 쓰고, 웹은 로그인한 사회복지사·관리자만 읽고 씁니다.

create table if not exists public.center_records (
  id text primary key,                          -- 기록 id(기존 data.json 의 id 를 그대로 씁니다)
  kind text not null,                           -- center | counselors | staff | beneficiaries | staffConsults | beneficiaryConsults
                                                -- | staffMeetings | staffTrainings | trainingPlans | laborCouncils | steeringCommittees | caseMeetings
                                                -- | staffChanges(직원변경 14일 점검의 예외 판단·메모)
  year int,                                     -- 해당 연도(없으면 비움)
  period int,                                   -- 월·분기·반기(없으면 비움)
  data jsonb not null,                          -- 기록 전체
  updated_at timestamptz not null default now(),
  updated_by text not null default ''           -- 마지막으로 고친 사람(앱에서 고른 작성자 이름, 없으면 컴퓨터 이름)
);
create index if not exists center_records_kind_idx on public.center_records (kind, year, period);

-- 고친 시각 자동 기록(Table Editor 나 SQL 로 고쳐도 남음)
create or replace function public.center_records_touch() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;
drop trigger if exists center_records_touch on public.center_records;
create trigger center_records_touch before update on public.center_records
  for each row execute function public.center_records_touch();

alter table public.center_records enable row level security;
drop policy if exists "center_records_all_sw_or_admin" on public.center_records;
create policy "center_records_all_sw_or_admin" on public.center_records
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());

notify pgrst, 'reload schema';

-- 확인용: 표 이름이 나오고 건수가 0 이면 성공(기존 자료는 앱이 올립니다)
select to_regclass('public.center_records') as center_records, (select count(*) from public.center_records) as rows_now;
