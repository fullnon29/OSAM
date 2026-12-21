-- 수급자 기준표를 서버(오샘케어 Supabase)에서 직원들이 함께 쓰도록 합니다.
--   ref_table_rows     기준표 본체: 한 줄 = 어르신 한 분의 한 가지 요양 방식(일반요양/가족요양). 칸은 모두 글자.
--   ref_table_history  저장할 때마다 바로 앞 판을 통째로 남긴 이력(앱의 「이전 판으로 되돌리기」)
-- 반드시 osamcare.com 프로젝트(OSAM, lvscywppavapsnxzflyq)의 SQL Editor 에서 실행하세요. (여러 번 실행해도 안전)
-- 서류정리 도구는 서비스 키로 읽고 쓰고, 웹은 로그인한 사회복지사·관리자만 읽고 씁니다.
-- Supabase 의 Table Editor 에서 ref_table_rows 를 직접 고쳐도 됩니다(고친 시각은 자동으로 기록됩니다).

create table if not exists public.ref_table_rows (
  id uuid primary key default gen_random_uuid(),
  sort_order int not null default 0,          -- 표에서 보이는 순서
  name text not null,                         -- 수급자명
  worker text not null default '',            -- 요양보호사(선생님마다 시간표가 다르면 줄을 나누고 이름을 적음)
  family text not null default '',            -- 가족케어
  visit text not null default '',             -- 방문시간
  days text not null default '',              -- 계약(요일)
  contract_min text not null default '',      -- 계약시간(분)
  cog text not null default '',               -- 인지
  phy text not null default '',               -- 신체
  emo text not null default '',               -- 정서
  house text not null default '',             -- 가사
  bath text not null default '',              -- 몸씻
  hy text not null default '',                -- 위생(V = 체크, - = 아님)
  bs text not null default '',                -- 몸씻기
  meal text not null default '',              -- 식사도움
  pos text not null default '',               -- 체위
  move text not null default '',              -- 이동
  toilet text not null default '',            -- 화장실
  cook text not null default '',              -- 식사준비
  personal text not null default '',          -- 개인활동
  note text not null default '',              -- 비고
  plan_note text not null default '',         -- 계획서비고(급여제공계획서 종합의견에서 옮긴 글, 보기만)
  updated_at timestamptz not null default now(),
  updated_by text not null default ''         -- 마지막으로 고친 사람(앱에서 고르면 그 이름, 아니면 컴퓨터 이름)
);
create index if not exists ref_table_rows_name_idx on public.ref_table_rows (name);
create index if not exists ref_table_rows_order_idx on public.ref_table_rows (sort_order, name);

-- 고친 시각 자동 기록(Table Editor 나 SQL 로 고쳐도 남음)
create or replace function public.ref_table_touch() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;
drop trigger if exists ref_table_rows_touch on public.ref_table_rows;
create trigger ref_table_rows_touch before update on public.ref_table_rows
  for each row execute function public.ref_table_touch();

create table if not exists public.ref_table_history (
  id uuid primary key default gen_random_uuid(),
  saved_at timestamptz not null default now(),   -- 이 판이 이력으로 남은 때(= 표가 바뀌기 직전)
  saved_by text not null default '',             -- 표를 바꾼 사람
  reason text not null default '',               -- 바꾼 이유(저장·엑셀 가져오기·되돌리기 …)
  row_count int not null default 0,
  version_saved_at timestamptz,                  -- 이 판 자체가 마지막으로 고쳐진 때
  rows jsonb not null                            -- 그 때의 표 전체
);
create index if not exists ref_table_history_saved_idx on public.ref_table_history (saved_at desc);

alter table public.ref_table_rows enable row level security;
alter table public.ref_table_history enable row level security;

drop policy if exists "ref_table_rows_all_sw_or_admin" on public.ref_table_rows;
create policy "ref_table_rows_all_sw_or_admin" on public.ref_table_rows
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());
drop policy if exists "ref_table_history_all_sw_or_admin" on public.ref_table_history;
create policy "ref_table_history_all_sw_or_admin" on public.ref_table_history
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());

notify pgrst, 'reload schema';

-- 확인용: 두 표 이름이 모두 나오면 성공
select to_regclass('public.ref_table_rows') as rows_table,
       to_regclass('public.ref_table_history') as history_table,
       (select count(*) from public.ref_table_rows) as rows_now;
