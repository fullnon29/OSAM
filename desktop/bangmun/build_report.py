# -*- coding: utf-8 -*-
"""
기록지작성 + 수급자일지 생성 스크립트 (시간배분 파일 기준)
사용법: python3 build_report.py <RFID경로> <YEAR> <MONTH> <"MM-DD,MM-DD"공휴일> <출력경로>
예   : python3 build_report.py RFID_202607.xlsx 2026 7 "07-17" 기록지작성_202607.xlsx
"""
import sys, re, random, calendar
from datetime import date, timedelta
import pandas as pd
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont

RFID_PATH = sys.argv[1]
YEAR = int(sys.argv[2])
MONTH = int(sys.argv[3])
HOLIDAYS_ARG = sys.argv[4]
OUT_PATH = sys.argv[5]
CONTRACT_PATH = sys.argv[6] if len(sys.argv) > 6 else "시간배분_최종저장.xlsx"

WEEKDAY_MAP = {"월":0,"화":1,"수":2,"목":3,"금":4,"토":5,"일":6}
TOLERANCE_OVER_MIN = 30
def parse_holidays(arg, year, month):
    """공휴일 인자를 날짜 집합으로 바꾼다.

    받아들이는 형식 (섞어 써도 된다):
      MM-DD / M-D / MM.DD / MM/DD / MMDD  → 그 날짜
      D / DD (일자만)                      → 처리 중인 달의 그 날
    구분자는 콤마나 공백. 마침표(.) 하나만 있으면 공휴일 없음으로 본다.
    """
    dates = set()
    for tok in re.split(r"[,\s]+", str(arg or "").strip()):
        if not tok or tok == ".":
            continue
        m = re.fullmatch(r"(\d{1,2})\s*[-/.]\s*(\d{1,2})", tok)
        if m:
            mm, dd = int(m.group(1)), int(m.group(2))
        elif re.fullmatch(r"\d{4}", tok):
            mm, dd = int(tok[:2]), int(tok[2:])
        elif re.fullmatch(r"\d{1,2}", tok):
            mm, dd = month, int(tok)          # 일자만 적은 경우
        else:
            sys.exit("[오류] 공휴일 형식을 알 수 없습니다: '%s'\n"
                     "       MM-DD 또는 일자만 넣어 주세요. "
                     "예: \"09-25,09-26\" 또는 \"25,26\"" % tok)
        try:
            dates.add(date(year, mm, dd))
        except ValueError:
            sys.exit("[오류] 없는 날짜입니다: '%s' -> %d년 %d월 %d일" % (tok, year, mm, dd))
    return dates

HOLIDAY_DATES = parse_holidays(HOLIDAYS_ARG, YEAR, MONTH)
if HOLIDAY_DATES:
    print("공휴일: " + ", ".join(f"{d:%m-%d}" for d in sorted(HOLIDAY_DATES)))
    other = sorted(d for d in HOLIDAY_DATES if d.month != MONTH)
    if other:
        print("  (주의) 처리 대상인 %d월이 아닌 날짜가 섞여 있습니다: %s"
              % (MONTH, ", ".join(f"{d:%m-%d}" for d in other)))
    sun = sorted(d for d in HOLIDAY_DATES if d.weekday() == 6)
    if sun:
        print("  (참고) 일요일은 넣지 않아도 자동으로 휴일로 잡습니다: "
              + ", ".join(f"{d:%m-%d}" for d in sun))

DETAIL_POOL = ["손발톱 정리","부축도움","식사준비","가사도움","찬거리 심부름","산책도움",
               "용모정리","주변정리정돈","말벗 도움","복약 도움","이동 도움","세안도움"]

COGNITIVE_DETAILS = ["인지활동", "일상생활 함께하기"]   # 5등급(인지지원) 전용 항목

def pick_details(exclude_chan=False, allow_malbeot=True, cognitive=False):
    # 5등급(인지지원): 인지활동·일상생활 함께하기 외에는 적지 않는다.
    if cognitive:
        return list(COGNITIVE_DETAILS)
    pool = list(DETAIL_POOL)
    if exclude_chan and "찬거리 심부름" in pool: pool.remove("찬거리 심부름")
    if not allow_malbeot and "말벗 도움" in pool: pool.remove("말벗 도움")
    n = min(3, len(pool))
    chosen = random.sample(pool, n)
    if "이동 도움" in chosen and "산책도움" in chosen:
        remaining = [x for x in pool if x not in chosen]
        idx = chosen.index("산책도움")
        chosen[idx] = random.choice(remaining) if remaining else chosen.pop(idx)
    return chosen

def get_hospital_note(text):
    if pd.isna(text): return None
    return "부축하여 병원동행" if "병원" in str(text) else None

def parse_visit_window(s):
    if pd.isna(s): return None, None
    m = re.match(r"\s*(\d{1,2})(\d{2})\s*~\s*(\d{1,2})(\d{2})\s*", str(s))
    if not m: return None, None
    h1,m1,h2,m2 = map(int, m.groups())
    return (h1,m1), (h2,m2)

def get_alloc(r):
    def v(col):
        x = r[col]; return 0 if pd.isna(x) else int(x)
    return (v("인지"), v("신체"), v("정서"), v("가사"))

# ---------- 1. 시간배분(계약) 로드 ----------
contract_df = pd.read_excel(CONTRACT_PATH, sheet_name="시간배분26")

# 기준 파일이 방문요양용 형식이 아니면 파이썬 오류 대신 무엇이 문제인지 알려 주고 멈춘다.
# (RFID 점검용 시간배분 표와 이름이 같아 바뀌어 들어가는 일이 있었다. 열이 다르다: 성명·신체·정서·가사·몸씻…)
_NEED = ["수급자명", "가족케어", "방문시간", "계약", "계약시간", "인지", "신체", "정서", "가사"]
_lack = [c for c in _NEED if c not in contract_df.columns]
if _lack:
    _cols = [str(c) for c in contract_df.columns]
    print("기준 파일의 열이 방문요양용이 아닙니다: " + CONTRACT_PATH, file=sys.stderr)
    print("  없는 열: " + ", ".join(_lack), file=sys.stderr)
    print("  지금 파일의 열: " + ", ".join(_cols[:12]) + (" …" if len(_cols) > 12 else ""), file=sys.stderr)
    if "성명" in _cols and "수급자명" not in _cols:
        print("  → RFID 점검용 시간배분 표가 들어 있는 것 같습니다. 방문요양용(수급자명·가족케어·방문시간·계약·계약시간 열이 있는) 파일이 든 폴더를 기준 폴더로 골라 주십시오.", file=sys.stderr)
    sys.exit(2)

contract_df["수급자명"] = contract_df["수급자명"].astype(str).str.strip()
contract_map, family_names = {}, set()
general_std_fallback, general_alloc_fallback, window_fallback = {}, {}, {}

for _, r in contract_df.iterrows():
    name = r["수급자명"]
    if pd.isna(name): continue
    days = [d for d in re.split(r"[/,\s]+", str(r["계약"]) if not pd.isna(r["계약"]) else "") if d in WEEKDAY_MAP]
    is_family = pd.notna(r["가족케어"])
    alloc = get_alloc(r)
    if is_family: family_names.add(name)
    else:
        general_std_fallback.setdefault(name, r["계약시간"])
        general_alloc_fallback.setdefault(name, alloc)
    std_minutes = r["계약시간"]
    vs, ve = parse_visit_window(r["방문시간"])
    window_fallback.setdefault(name, (vs, ve))
    for d in days:
        contract_map[(name, WEEKDAY_MAP[d])] = {"family": is_family, "std_minutes": std_minutes,
                                                   "visit_start": vs, "visit_end": ve, "alloc": alloc}

# ---------- 개별 데이터 보정 (실제 계약과 시간배분 파일 수치가 달랐던 것으로 확인된 건들) ----------
CHOI = "최달수"
if any((CHOI, WEEKDAY_MAP[d]) in contract_map for d in WEEKDAY_MAP):
    for d in ["월","수","금"]:
        k=(CHOI,WEEKDAY_MAP[d])
        if k in contract_map: contract_map[k].update(family=False, std_minutes=180, alloc=(0,60,30,90))
    for d in ["화","목","토","일"]:
        k=(CHOI,WEEKDAY_MAP[d])
        if k in contract_map: contract_map[k].update(family=True, std_minutes=60, alloc=(0,60,0,0))
    family_names.add(CHOI)
    gr = contract_map.get((CHOI, WEEKDAY_MAP["월"]))
    if gr: general_std_fallback[CHOI]=gr["std_minutes"]; general_alloc_fallback[CHOI]=gr["alloc"]

for nm, std, alloc in [("이점수", 180, (0,60,30,90)), ("최순자", 150, (0,60,0,90))]:
    for wd in range(7):
        k = (nm, wd)
        if k in contract_map:
            contract_map[k]["std_minutes"] = std
            contract_map[k]["alloc"] = alloc
    general_std_fallback[nm] = std
    general_alloc_fallback[nm] = alloc

# ---------- 2. RFID ----------
rfid_df = pd.read_excel(RFID_PATH)
rfid_df["수급자명"] = rfid_df["수급자명"].astype(str).str.strip()
rfid_df["시작일시_dt"] = pd.to_datetime(rfid_df["시작일시"], errors="coerce")
rfid_df["종료일시_dt"] = pd.to_datetime(rfid_df["종료일시"], errors="coerce")
care_df = rfid_df[~rfid_df["구분"].astype(str).str.contains("사회복지사", na=False)].copy()

# 계약 기준에 없는 수급자: 오류 없이 넘어가지만 연장·단축 판정과 가족케어 구분이 빠진다. 이름을 알려 준다.
_no_contract = sorted(set(care_df["수급자명"]) - set(contract_df["수급자명"]))
if _no_contract:
    print(f"경고: 계약 기준에 없는 수급자 {len(_no_contract)}명 — {', '.join(_no_contract)}")
    print("경고:   이분들은 연장·단축 판정과 가족케어 구분이 빠집니다. 기준 파일(시간배분)에 계약 정보를 추가한 뒤 다시 만드십시오.")

def get_date(row):
    if pd.notna(row["시작일시_dt"]): return row["시작일시_dt"].date()
    if pd.notna(row["종료일시_dt"]): return row["종료일시_dt"].date()
    return None
care_df["방문일"] = care_df.apply(get_date, axis=1)
visit_counts = care_df.groupby(["수급자명","방문일"]).size().to_dict()

results = []
for _, row in care_df.iterrows():
    name = row["수급자명"]; caregiver = row["요양보호사명"]; visit_date = row["방문일"]
    if visit_date is None: continue
    weekday_idx = visit_date.weekday()
    start_dt, end_dt, total_min = row["시작일시_dt"], row["종료일시_dt"], row["총시간"]
    reasons, missing_tag = [], False

    info = contract_map.get((name, weekday_idx))
    win = (info["visit_start"], info["visit_end"]) if info is not None else window_fallback.get(name, (None,None))
    vs, ve = win

    if pd.isna(start_dt) and pd.isna(end_dt):
        reasons.append("시작/종료 태그 모두 누락"); missing_tag = True
    elif pd.isna(start_dt) or pd.isna(end_dt):
        # 태그가 하나뿐: 그 태그가 방문시간의 시작에 가까운지 끝에 가까운지로 사유를 가른다.
        #   시작 쪽에 찍힘 → 종료태그를 깜박함
        #   종료 쪽에 찍힘 → 시작할 때 못 찍고 종료 때만 찍은 것
        missing_tag = True
        only_dt = end_dt if pd.isna(start_dt) else start_dt
        if vs and ve and pd.notna(only_dt):
            am = only_dt.hour*60+only_dt.minute
            ds, de = abs(am-(vs[0]*60+vs[1])), abs(am-(ve[0]*60+ve[1]))
            reasons.append("시작시 종료 태그가 나옴 태그 못찍고 케어함" if de<ds else "종료태그를 깜박함")
        elif pd.isna(start_dt):
            reasons.append("시작 태그 누락")
        else:
            reasons.append("종료태그를 깜박함")

    is_family_visit = info["family"] if info is not None else (name in family_names)
    eff_std = info["std_minutes"] if info is not None else general_std_fallback.get(name)
    eff_alloc = info["alloc"] if info is not None else general_alloc_fallback.get(name)
    emo_minutes = eff_alloc[2] if eff_alloc is not None else 0
    allow_malbeot = pd.notna(emo_minutes) and emo_minutes and emo_minutes > 0   # 정서 시간이 없으면 말벗 도움 제외
    cog_minutes = eff_alloc[0] if eff_alloc is not None else 0
    is_cognitive = bool(pd.notna(cog_minutes) and cog_minutes and cog_minutes > 0)   # 인지 시간이 있으면 5등급

    request_labels, under_flag = [], False
    if not is_family_visit and (visit_date in HOLIDAY_DATES or weekday_idx==6):
        request_labels.append("휴일")
    if visit_counts.get((name, visit_date), 0) >= 2:
        request_labels.append("1일 2회")
    if not is_family_visit and not missing_tag and pd.notna(eff_std) and pd.notna(total_min):
        if total_min - eff_std >= TOLERANCE_OVER_MIN:
            request_labels.append("연장")
        elif total_min < eff_std:
            request_labels.append("단축"); under_flag = True

    if request_labels:
        note = get_hospital_note(row["특이사항"])
        detail_str = note if note else (", ".join(pick_details(exclude_chan=under_flag, allow_malbeot=allow_malbeot, cognitive=is_cognitive)) + ("" if is_cognitive else " 등"))
        reasons.append(f"어르신의 요청으로 {', '.join(request_labels)} 케어함 ({detail_str})")

    if str(row["전송구분"]).strip() == "직접" and "확인" not in reasons:
        reasons.append("확인")

    alloc = (None, None, None, None)
    if not missing_tag and pd.notna(total_min):
        base_alloc = info["alloc"] if info is not None else general_alloc_fallback.get(name)
        base_std = info["std_minutes"] if info is not None else general_std_fallback.get(name)
        if base_alloc is not None and pd.notna(base_std):
            diff = total_min - base_std
            cog, phy, emo, house = base_alloc
            alloc = (cog, phy+diff, emo, house) if diff>=0 else (None, None, emo, house)

    if reasons:
        results.append({"수급자명":name,"요양사명":caregiver,"일자":visit_date.strftime("%d"),
            "총시간": int(total_min) if pd.notna(total_min) else None,
            "시작시간": start_dt.strftime("%H:%M") if pd.notna(start_dt) else "-",
            "종료시간": end_dt.strftime("%H:%M") if pd.notna(end_dt) else "-",
            "인지":alloc[0],"신체":alloc[1],"정서":alloc[2],"가사":alloc[3],
            "내용":"; ".join(reasons), "_date": visit_date})

out_df = pd.DataFrame(results).sort_values(["수급자명","_date"]).reset_index(drop=True) if results else pd.DataFrame(
    columns=["수급자명","요양사명","일자","총시간","시작시간","종료시간","인지","신체","정서","가사","내용","_date"])
print(f"총 예외 건수: {len(out_df)} / 전체 급여건수: {len(care_df)}")

# ---------- 3. 출력 ----------
FONT_NAME="맑은 고딕"
title_font=Font(name=FONT_NAME,size=12,bold=True); header_font=Font(name=FONT_NAME,size=10,bold=True)
cell_font=Font(name=FONT_NAME,size=10); red_font=Font(name=FONT_NAME,size=10,color="FFFF0000")
center=Alignment(horizontal="center",vertical="center",wrap_text=True)
left=Alignment(horizontal="left",vertical="center",wrap_text=True)
thin=Side(style="thin",color="000000"); border=Border(left=thin,right=thin,top=thin,bottom=thin)

wb = openpyxl.Workbook(); ws = wb.active
ws.title = f"{MONTH:02d}-기록지작성(자동)"
headers = ["순번","수급자명","(요양사명)","일자","총시간","시작시간","종료시간","인지","신체","정서","가사","내용","비고"]
ws.append([f"          수급자 일지 현황 ({YEAR}년 {MONTH:02d}월)        "] + [None]*(len(headers)-1))
ws.merge_cells(start_row=1,start_column=1,end_row=1,end_column=len(headers))
ws.cell(row=1,column=1).font=title_font; ws.cell(row=1,column=1).alignment=center
ws.append(headers)
for c in range(1,len(headers)+1):
    cell=ws.cell(row=2,column=c); cell.font=header_font; cell.alignment=center; cell.border=border
r=3
for i,row in out_df.iterrows():
    vals=[i+1,row["수급자명"],row["요양사명"],row["일자"],row["총시간"],row["시작시간"],row["종료시간"],
          row["인지"],row["신체"],row["정서"],row["가사"],row["내용"],None]
    is_holiday_date = row["_date"] in HOLIDAY_DATES or row["_date"].weekday()==6
    for c,v in enumerate(vals,start=1):
        cell=ws.cell(row=r,column=c,value=v)
        cell.font = red_font if (c==4 and is_holiday_date) else cell_font
        cell.border=border
        cell.alignment = center if c!=12 else left
    r+=1
for i,w in enumerate([6,10,10,6,8,9,9,6,6,6,6,65,12], start=1):
    ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width=w
ws.freeze_panes="A3"

# ---------- 4. 수급자일지 시트 ----------
ws2 = wb.create_sheet(f"{MONTH:02d}-수급자일지(자동)")
def week_key(day):
    # 그 주 월요일의 절대 날짜로 묶는다. ISO 주차(isocalendar)를 쓰면 1월 1~3일이
    # 전년도 53주로 잡혀 정렬 시 맨 뒤로 밀리는 문제가 있어 이 방식으로 바꿈.
    d = date(YEAR, MONTH, day)
    return (d - timedelta(days=d.weekday())).toordinal()
bold_font12 = Font(name=FONT_NAME, size=12, bold=True)
red_inline = InlineFont(rFont=FONT_NAME, sz=12, b=True, color="FFFF0000")
black_inline = InlineFont(rFont=FONT_NAME, sz=12, b=True, color="FF000000")

def build_rich_days(days):
    days = sorted(days); groups = {}
    for d in days: groups.setdefault(week_key(d), []).append(d)
    weeks = sorted(groups.keys())
    parts = []
    for wi, wk in enumerate(weeks):
        wdays = groups[wk]
        for di, d in enumerate(wdays):
            is_hol = date(YEAR, MONTH, d) in HOLIDAY_DATES or date(YEAR, MONTH, d).weekday() == 6
            parts.append(TextBlock(red_inline if is_hol else black_inline, str(d)))
            if di < len(wdays)-1: parts.append(TextBlock(black_inline, ","))
        if wi < len(weeks)-1: parts.append(TextBlock(black_inline, "/"))
    return CellRichText(*parts) if parts else None

pair_days = {}
for _, r_ in out_df.iterrows():
    pair_days.setdefault((r_["수급자명"], r_["요양사명"]), set()).add(int(r_["일자"]))
all_pairs = care_df[["수급자명","요양보호사명"]].drop_duplicates().sort_values(["수급자명","요양보호사명"]).values.tolist()

last_day = calendar.monthrange(YEAR, MONTH)[1]
ws2.append([None]*5 + [f"{YEAR}.{MONTH:02d}.{last_day:02d}"])
ws2.cell(row=1, column=6).alignment = Alignment(horizontal="right")
ws2.cell(row=1, column=6).font = bold_font12
ws2.append(["순번","수급자명","요양사명","날짜(일지)","상태변화","비고"])
for c in range(1,7):
    cell = ws2.cell(row=2, column=c); cell.font=bold_font12; cell.alignment=center; cell.border=border
r=3; seq=0; last=None
for name, caregiver in all_pairs:
    if name != last: seq += 1; last = name
    days_set = pair_days.get((name, caregiver))
    date_cell_val = build_rich_days(days_set) if days_set else None
    vals=[seq, name, caregiver, date_cell_val, None, None]
    for c, v in enumerate(vals, start=1):
        cell = ws2.cell(row=r, column=c, value=v); cell.border=border; cell.alignment=center
        if c != 4: cell.font = bold_font12
    r += 1
for i,w in enumerate([6,10,10,45,10,10], start=1):
    ws2.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
ws2.freeze_panes = "A3"

wb.save(OUT_PATH)
print("저장:", OUT_PATH)
