-- 서류정리 도구의 「사회복지사 업무」(모니터링·급여계획) 저장용 표.
--   care_monitorings    반기·수시 모니터링(급여제공 결과평가)
--   care_service_plans  급여제공계획 재작성 초안·확정본
--   care_iyong_plans    공단 개인별장기요양이용계획서의 권고 내용(어느 PC에서나 같은 근거를 쓰려고 서버에 둡니다)
--   care_documents.worklog_checks  업무수행일지 PDF 의 체크 표시(유지/악화/호전·제공/미제공·계획 유지/재작성)
-- 반드시 osamcare.com 프로젝트(OSAM, lvscywppavapsnxzflyq)의 SQL Editor 에서 실행하세요. (여러 번 실행해도 안전)
-- 기존 표의 내용은 바꾸지 않습니다(칸 하나 추가, 표 세 개 새로 만들기).

alter table public.care_documents add column if not exists worklog_checks jsonb;
comment on column public.care_documents.worklog_checks is
  '업무수행일지 PDF 에서 좌표로 읽은 체크 표시. 글자 추출에는 체크가 빠지므로 따로 보관합니다';

create table if not exists public.care_monitorings (
  id uuid primary key default gen_random_uuid(),
  care_recipient_id uuid not null references public.care_recipients(id) on delete cascade,
  period text not null,                            -- 예: 2026-H2 (수시는 2026-H2-수시1)
  kind text not null default 'regular' check (kind in ('regular', 'adhoc')),
  period_from date not null,                       -- 평가 대상 기간
  period_to date not null,
  assessed_at date not null default current_date,  -- 평가(작성)일 — 평가 필수 확인사항
  author_id uuid references public.profiles(id),   -- 작성자 — 평가 필수 확인사항
  items jsonb not null default '{}'::jsonb,        -- 8항목 글 { i1..i8 } (i8 = 종합평가·총평 — 평가 필수 확인사항)
  basis jsonb,                                     -- 작성할 때 본 근거(일지 집계 등)의 사본
  decision text check (decision in ('rewrite', 'keep')),  -- 계획서 재작성 / 유지(재작성 생략)
  decision_basis text,                             -- 유지(생략)할 때의 판단근거
  changes jsonb not null default '[]'::jsonb,      -- 변경 항목 표 [{ label, from, to, lasting, reason }]
  plan_no text,                                    -- 평가한 급여제공계획서 번호
  rewrite_due date,                                -- 재작성 기한(평가일 + 30일)
  portal_entered_at date,                          -- 포털에 입력한 날(사람이 표시)
  status text not null default 'draft' check (status in ('draft', 'completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists care_monitorings_recipient_idx on public.care_monitorings(care_recipient_id, period_to desc);

create table if not exists public.care_service_plans (
  id uuid primary key default gen_random_uuid(),
  care_recipient_id uuid not null references public.care_recipients(id) on delete cascade,
  version int not null default 1,
  author_id uuid references public.profiles(id),
  written_at date not null default current_date,   -- 작성일
  applied_from date,                               -- 적용기간
  applied_to date,
  goals text,                                      -- 장기요양 세부목표
  opinion jsonb not null default '{}'::jsonb,      -- 종합의견 { s1 상태, s2 제공방향, s3 이용계획서와 다른 내용, s4 모니터링 반영, extra ※ }
  time_alloc jsonb not null default '[]'::jsonb,   -- 시간표 [{ group, label, cycle, minutes }]
  weekly jsonb,                                    -- { count 주 횟수, minutes 회당 분, family 가족요양 }
  change_reason text,                              -- 변경 사유(기능상태 변화·수급자 욕구·보호자 요구 등)
  basis jsonb,                                     -- 근거 { assessment_id, monitoring_id, prev_plan_no, iyong_seq }
  notice_due date,                                 -- 공단 통보 기한(적용 시작일)
  portal_plan_no text,                             -- 포털에 등록된 계획서 번호(받은 계획서와 대조되면 채움)
  portal_matched_at timestamptz,
  status text not null default 'draft' check (status in ('draft', 'completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists care_service_plans_recipient_idx on public.care_service_plans(care_recipient_id, created_at desc);

create table if not exists public.care_iyong_plans (
  ltc_no text primary key,                         -- 장기요양인정번호(순번 제외)
  name text not null,
  plan_seq text,                                   -- 이용계획서 일련번호
  issued_at date,
  valid_from date,
  valid_to date,
  parsed jsonb not null,                           -- 권고 내용(욕구·목표·필요영역·필요내용·이용 횟수) — 주민등록번호·주소는 담지 않습니다
  updated_at timestamptz not null default now()
);

alter table public.care_monitorings enable row level security;
alter table public.care_service_plans enable row level security;
alter table public.care_iyong_plans enable row level security;

-- 서류정리 도구는 서비스 키로 읽고 씁니다. 웹은 로그인한 사회복지사·관리자만.
drop policy if exists "care_monitorings_all_sw_or_admin" on public.care_monitorings;
create policy "care_monitorings_all_sw_or_admin" on public.care_monitorings
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());
drop policy if exists "care_service_plans_all_sw_or_admin" on public.care_service_plans;
create policy "care_service_plans_all_sw_or_admin" on public.care_service_plans
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());
drop policy if exists "care_iyong_plans_all_sw_or_admin" on public.care_iyong_plans;
create policy "care_iyong_plans_all_sw_or_admin" on public.care_iyong_plans
  for all using (public.is_social_worker() or public.is_admin()) with check (public.is_social_worker() or public.is_admin());

notify pgrst, 'reload schema';

-- 확인용: 네 칸 모두 값이 나오면 성공 (마지막 칸은 1)
select to_regclass('public.care_monitorings') as monitorings,
       to_regclass('public.care_service_plans') as service_plans,
       to_regclass('public.care_iyong_plans') as iyong_plans,
       (select count(*) from information_schema.columns
         where table_schema = 'public' and table_name = 'care_documents' and column_name = 'worklog_checks') as worklog_checks_column;
