# -*- coding: utf-8 -*-
"""2027 근로계약서(시급제) 생성: 2026 HML 양식 + 직원 현황 엑셀 -> 2027 HML (1명 1섹션)
사용: python make_2027_contracts.py <직원엑셀.xls> <2026양식.hml> <출력.hml>
규칙(사용자 확정 2026-12-21):
 - 대상: 친족케어(○) 아닌 요양보호사. 금액은 안내표 고정액(산식 무시)
 - 최저 10,700 / 주휴 2,140 / 기타수당(연차포함) 660 → 총시급 13,500 (이전 13,100원이던 사람 전원, 1년 구분 없음)
 - 1년 기준일 2027-01-01(입사일 <= 2026-01-01 이면 1년 이상), 급여적용 2027-01-01~2027-12-31
 - 현재 시급이 13,100 이 아닌 사람(및 0원)은 금액 공란
"""
import sys, re, io
import xlrd
from xml.sax.saxutils import escape

xls, tpl_path, out_path = sys.argv[1:4]
STD = 13100
BASE, JUHYU = 10700, 2140
YEON = {"under": 660, "over": 660}  # 사용자 지시 2026-12-21: 이전 13,100원이던 사람은 전원 총시급 13,500원(기타수당 660), 1년 구분 없음
REF = (2026, 1, 1)  # 이 날짜 이하 입사 = 2027-01-01 기준 1년 이상

wb = xlrd.open_workbook(xls, ignore_workbook_corruption=True)
ws = wb.sheet_by_index(0)
H = [ws.cell_value(2, c) for c in range(ws.ncols)]
E = [{H[c]: ws.cell_value(r, c) for c in range(ws.ncols)} for r in range(3, ws.nrows)]
E = [d for d in E if str(d["이름"]).strip()]
targets = [d for d in E if str(d["친족케어"]).strip() != "○" and d["직종구분"] == "요양보호사"]

s = open(tpl_path, encoding="utf-8", newline="").read()
bi = s.find("<BODY>")
head, body = s[:bi], s[bi:]
idx = [m.start() for m in re.finditer(r"<SECTION ", body)]
end_last = body.rfind("</SECTION>") + len("</SECTION>")
bounds = idx + [end_last]
secs = [body[bounds[i]:bounds[i + 1]] for i in range(len(idx))]
tail = body[end_last:]
CH = re.compile(r"<CHAR>(.*?)</CHAR>", re.S)

# 2026 근무시간 이월(이름 -> 시간)
prev_time = {}
for sec in secs:
    c = CH.findall(sec)
    nm = re.search(r"라 함\)과\s*(\S+)\s*\(이하", c[1]).group(1)
    prev_time[nm] = re.search(r"② 근무시간 :\s*(\S+)", c[19]).group(1)

tpl = secs[0]  # 기타수당 716 / 총시급 13,100 인 기본형
assert "716 원" in tpl and "<CHAR>13,100</CHAR>" in tpl
FLD = re.compile(r'<FIELDBEGIN Command="=SUM\(ABOVE\)\?\?%g,;;[\d,]+"[^>]*/><CHAR>[\d,]+</CHAR><FIELDEND[^>]*/>')
assert len(FLD.findall(tpl)) == 1

def parse_date(v):
    y, m, d = map(int, str(v)[:10].split("-")); return (y, m, d)

def ins_marks(code):
    on = lambda ch, label: ("■ " if ch in code else "□ ") + label
    return "  " + on("고", "고용보험") + "     " + on("산", "산재보험") + "     " + on("국", "국민연금") + "     " + on("건", "건강보험")

def fill(d):
    name = str(d["이름"]).strip()
    over = parse_date(d["입사일자"]) <= REF
    yeon = YEON["over" if over else "under"]
    rate = int(d["시급"])
    blank = rate != STD
    sec = tpl
    # 고정 문구
    rep = [
        ("  2026 년   01 월  01 일부터", "  2027 년   01 월  01 일부터"),
        (" 1) 급여적용기간 :  2026 년 01월 01일부터   2026년 12월 31일까지", " 1) 급여적용기간 :  2027 년 01월 01일부터   2027년 12월 31일까지"),
        ("근로계약일 :   2025  년  12 월  31 일 ", "근로계약일 :   2026  년  12 월  31 일 "),
    ]
    for a, b in rep:
        assert sec.count(f"<CHAR>{a}</CHAR>") == 1, a
        sec = sec.replace(f"<CHAR>{a}</CHAR>", f"<CHAR>{b}</CHAR>")
    # 금액
    if blank:
        for a in ("10,320 원", "2,064 원", "716 원"):
            sec = sec.replace(f"<CHAR>{a}</CHAR>", "<CHAR>          원</CHAR>")
        sec = FLD.sub("<CHAR>        </CHAR>", sec)
    else:
        tot = BASE + JUHYU + yeon
        sec = sec.replace("<CHAR>10,320 원</CHAR>", f"<CHAR>{BASE:,} 원</CHAR>")
        sec = sec.replace("<CHAR>2,064 원</CHAR>", f"<CHAR>{JUHYU:,} 원</CHAR>")
        sec = sec.replace("<CHAR>716 원</CHAR>", f"<CHAR>{yeon:,} 원</CHAR>")
        sec = re.sub(r'(<FIELDBEGIN Command="=SUM\(ABOVE\)\?\?%g,;;)13,100(")', lambda m: f"{m.group(1)}{tot:,}{m.group(2)}", sec)
        sec = sec.replace("<CHAR>13,100</CHAR>", f"<CHAR>{tot:,}</CHAR>")
    # 사람별 칸 (CHAR 순번)
    addr = (str(d["주소"]).strip() + " " + str(d["상세주소"]).strip()).strip() or " "
    _acc = (str(d["급여계좌"]).strip().split("/") + ["", ""])  # 은행/계좌번호/예금주
    bank, acct = _acc[0].strip(), _acc[1].strip()
    time = prev_time.get(name, "09:00~12:00")
    val = {
        1: lambda c: re.sub(r"(라 함\)과\s*)\S+(\s*\(이하)", lambda m: m.group(1) + name + m.group(2), c),
        19: lambda c: re.sub(r"(② 근무시간 :\s*)\S+", lambda m: m.group(1) + time, c),
        61: lambda c: f"   ( {bank},{acct},{name} )",
        102: lambda c: name,
        104: lambda c: str(d["주민등록번호"]).strip(),
        106: lambda c: addr,
        109: lambda c: f"(연락처: {str(d['휴대전화']).strip()} )",
    }
    k = [-1]
    def sub(m):
        k[0] += 1
        f = val.get(k[0])
        return f"<CHAR>{escape(f(m.group(1)))}</CHAR>" if f else m.group(0)
    # 사회보험 체크는 별도 문자열 치환(고정 문구)
    code = str(d["사회보험가입"]).strip()
    sec = sec.replace("<CHAR>  □ 고용보험     □ 산재보험     □ 국민연금     □ 건강보험</CHAR>", f"<CHAR>{ins_marks(code)}</CHAR>")
    sec = CH.sub(sub, sec)
    return sec, dict(name=name, over=over, rate=rate, blank=blank, time=time, code=code, mode=d["수당산정방식"], hired=str(d["입사일자"])[:10])

out_secs, info = [], []
for n, d in enumerate(targets):
    sec, i = fill(d)
    sec = re.sub(r'<SECTION Id="\d+"', f'<SECTION Id="{n}"', sec, count=1)
    out_secs.append(sec); info.append(i)

new_head = head.replace('SecCnt="70"', f'SecCnt="{len(out_secs)}"')
assert new_head != head
open(out_path, "w", encoding="utf-8", newline="").write(new_head + "<BODY>" if False else new_head + body[:idx[0]] + "".join(out_secs) + tail)

import json
json.dump(info, open(out_path + ".info.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("생성", len(out_secs), "명 ->", out_path)
