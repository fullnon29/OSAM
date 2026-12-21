# -*- coding: utf-8 -*-
"""
월별 시간변경기록지 생성 스크립트 (RFID 미사용)
'시간배분' 파일의 방문시간(계약)과 '일정계획' 파일의 그날 시작/종료시간이
다른 항목만 추출하여 카드형 템플릿으로 작성.
사용법: python3 build_time_change.py <일정계획경로> <시간배분경로> <YEAR> <MONTH> <출력경로>
"""
import sys, re
from datetime import date, timedelta
import pandas as pd
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side
from openpyxl.worksheet.page import PageMargins

SCHEDULE_PATH = sys.argv[1]
CONTRACT_PATH = sys.argv[2]
YEAR = int(sys.argv[3])
MONTH = int(sys.argv[4])
OUT_PATH = sys.argv[5]
WEEKDAY_MAP = {"월":0,"화":1,"수":2,"목":3,"금":4,"토":5,"일":6}

def parse_visit_window(s):
    if pd.isna(s): return None, None
    m = re.match(r"\s*(\d{1,2})(\d{2})\s*~\s*(\d{1,2})(\d{2})\s*", str(s))
    if not m: return None, None
    h1,m1,h2,m2 = map(int, m.groups())
    return (h1,m1), (h2,m2)

def hm(s):
    h, m = str(s).split(":")
    return int(h), int(m)

# ---------- 1. 시간배분: (수급자명, 요일) -> 방문시간(계약 시작/종료) ----------
contract_df = pd.read_excel(CONTRACT_PATH, sheet_name="시간배분26")

_NEED = ["수급자명", "방문시간", "계약"]
_lack = [c for c in _NEED if c not in contract_df.columns]
if _lack:
    _cols = [str(c) for c in contract_df.columns]
    print("기준 파일의 열이 방문요양용이 아닙니다: " + CONTRACT_PATH, file=sys.stderr)
    print("  없는 열: " + ", ".join(_lack), file=sys.stderr)
    print("  지금 파일의 열: " + ", ".join(_cols[:12]) + (" …" if len(_cols) > 12 else ""), file=sys.stderr)
    if "성명" in _cols and "수급자명" not in _cols:
        print("  → RFID 점검용 시간배분 표가 들어 있는 것 같습니다. 방문요양용 파일이 든 폴더를 기준 폴더로 골라 주십시오.", file=sys.stderr)
    sys.exit(2)

contract_df["수급자명"] = contract_df["수급자명"].astype(str).str.strip()
visit_window_map, window_fallback = {}, {}
for _, r in contract_df.iterrows():
    name = r["수급자명"]
    if pd.isna(name): continue
    days = [d for d in re.split(r"[/,\s]+", str(r["계약"]) if not pd.isna(r["계약"]) else "") if d in WEEKDAY_MAP]
    vs, ve = parse_visit_window(r["방문시간"])
    window_fallback.setdefault(name, (vs, ve))
    for d in days:
        visit_window_map[(name, WEEKDAY_MAP[d])] = (vs, ve)

# ---------- 2. 일정계획: 당일 시작/종료시간과 비교 ----------
sched = pd.read_excel(SCHEDULE_PATH, sheet_name="일정계획")
sched["수급자명"] = sched["수급자명"].astype(str).str.strip()
sched["일자_dt"] = pd.to_datetime(sched["일자"]).dt.date
sched = sched.drop_duplicates(subset=["수급자명", "일자_dt", "시작시간", "종료시간"])

_no_contract = sorted(set(sched["수급자명"]) - set(contract_df["수급자명"]))
if _no_contract:
    print(f"경고: 일정계획에는 있는데 시간배분 기준에 없는 수급자 {len(_no_contract)}명 — {', '.join(_no_contract)}")
    print("경고:   이분들은 시간변경 비교에서 빠집니다.")

records = []
for _, r in sched.iterrows():
    name = r["수급자명"]; d = r["일자_dt"]
    actual_start = hm(r["시작시간"]); actual_end = hm(r["종료시간"])
    win = visit_window_map.get((name, d.weekday())) or window_fallback.get(name)
    if win is None: continue
    vs, ve = win
    if vs is None or ve is None: continue
    if (actual_start, actual_end) != (vs, ve):
        records.append({
            "수급자명": name, "일": d.day,
            "변경내용": f"{vs[0]:02d}:{vs[1]:02d}~{ve[0]:02d}:{ve[1]:02d}(계약) → {actual_start[0]:02d}:{actual_start[1]:02d}~{actual_end[0]:02d}:{actual_end[1]:02d}(일정계획)",
            "변경사유": "어르신의 요청으로 시간 변경하여 케어함",
        })

rec_df = pd.DataFrame(records)
print(f"총 {len(rec_df)}건 (방문시간과 일정계획 시작/종료시간이 다른 건)")

def week_key(day):
    # 그 주 월요일의 절대 날짜로 묶는다. ISO 주차(isocalendar)를 쓰면 1월 1~3일이
    # 전년도 53주로 잡혀 시트 순서가 뒤집히는 문제가 있어 이 방식으로 바꿈.
    d = date(YEAR, MONTH, day)
    return (d - timedelta(days=d.weekday())).toordinal()
def week_range_label(days):
    d0, d1 = min(days), max(days)
    return f"{MONTH:02d}.{d0:02d}~{MONTH:02d}.{d1:02d}"

FONT_NAME = "맑은 고딕"
title_font = Font(name=FONT_NAME, size=10, bold=True)
header_font = Font(name=FONT_NAME, size=10, bold=True)
cell_font = Font(name=FONT_NAME, size=10)
center = Alignment(horizontal="center", vertical="center", wrap_text=True)
thin = Side(style="thin", color="000000")
border = Border(left=thin, right=thin, top=thin, bottom=thin)

wb = openpyxl.Workbook(); wb.remove(wb.active)
if len(rec_df) > 0:
    rec_df["week"] = rec_df["일"].apply(week_key)
    for wk in sorted(rec_df["week"].unique()):
        wk_df = rec_df[rec_df["week"] == wk].sort_values("수급자명").reset_index(drop=True)
        label = week_range_label(wk_df["일"].tolist())
        ws = wb.create_sheet(label[:31])
        ws.append([f"( {YEAR} )년 ( {MONTH} )월 급여제공 일정변경기록지"] + [None]*6)
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=7)
        ws.cell(row=1, column=1).font = title_font
        ws.cell(row=1, column=1).alignment = center
        r = 3
        for _, rec in wk_df.iterrows():
            ws.cell(row=r, column=1, value="날짜 ").font = header_font
            ws.cell(row=r, column=2, value=f"{MONTH:02d}.{rec['일']:02d}").font = cell_font
            ws.cell(row=r, column=3, value="수급자명").font = header_font
            ws.cell(row=r, column=4, value=rec["수급자명"]).font = cell_font
            ws.cell(row=r, column=5, value="변경내용").font = header_font
            ws.cell(row=r, column=6, value=rec["변경내용"]).font = cell_font
            ws.merge_cells(start_row=r, start_column=6, end_row=r, end_column=7)
            for c in range(1, 8):
                ws.cell(row=r, column=c).border = border
                ws.cell(row=r, column=c).alignment = center
            r += 1
            ws.cell(row=r, column=1, value="변경사유").font = header_font
            ws.cell(row=r, column=2, value=rec["변경사유"]).font = cell_font
            ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=7)
            for c in range(1, 8):
                ws.cell(row=r, column=c).border = border
                ws.cell(row=r, column=c).alignment = center
            r += 2
        for i, w in enumerate([8, 14, 10, 10, 10, 24, 10], start=1):
            ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
        ws.page_setup.orientation = "landscape"
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.page_margins = PageMargins(left=0.4, right=0.4, top=0.5, bottom=0.5)
else:
    wb.create_sheet("결과없음")

wb.save(OUT_PATH)
print("저장:", OUT_PATH)
