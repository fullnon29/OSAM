# -*- coding: utf-8 -*-
"""2027 장기요양급여제공 변경계약서(수급자 정보 부분) 생성
사용: python make_2027_recipient_contracts.py <수급자엑셀.xls> <2026양식.hml> <출력.hml>
- 본(양식): 2026 양식의 첫 장(칸이 모두 있는 장). 장별로 바뀌는 칸만 교체.
- 대상: 친족케어(O) 아닌 수급자 전원(해지일이 적힌 사람도 포함)
- 별표: [별표 1]=2026 수가(변경 전), [별표 2]=2027 수가(변경 후). 값은 수가_2027.json (보건복지부 사전 배포 자료)
"""
import sys, re, json
import xlrd
from xml.sax.saxutils import escape

xls, tpl_path, out_path = sys.argv[1:4]
import os
FEE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '수가_2027.json'), encoding='utf-8'))
START = "2027. 01. 01"      # 변경일자/계약기간 시작
CONTRACT_DATE = (2026, 12, 31)

wb = xlrd.open_workbook(xls, ignore_workbook_corruption=True)
ws = wb.sheet_by_index(0)
H = [str(ws.cell_value(2, c)) for c in range(ws.ncols)]
R = [{H[c]: ws.cell_value(r, c) for c in range(ws.ncols)} for r in range(3, ws.nrows)]
R = [d for d in R if str(d["수급자명"]).strip()]
T = lambda d, k: str(d[k]).strip()
fam = [d for d in R if T(d, "친족케어") == "O"]
canc = [d for d in R if T(d, "친족케어") != "O" and T(d, "해지일")]
targets = [d for d in R if T(d, "친족케어") != "O"]  # 해지일이 있는 사람도 포함(사용자 지시 2026-12-21)

s = open(tpl_path, encoding="utf-8", newline="").read()
bi = s.find("<BODY>")
head, body = s[:bi], s[bi:]
idx = [m.start() for m in re.finditer(r"<SECTION ", body)]
end_last = body.rfind("</SECTION>") + len("</SECTION>")
bd = idx + [end_last]
secs = [body[bd[i]:bd[i + 1]] for i in range(len(idx))]
tail = body[end_last:]
CH = re.compile(r"<CHAR>(.*?)</CHAR>", re.S)
base = secs[0]
bc = CH.findall(base)
assert len(bc) == 188 and bc[8] == "성 명" and bc[10] == "등 급" and bc[18] == "주 소" and bc[16] == "연락처"
assert bc[61] == "2026.01.01." and "상기사항을 2026. 01. 01부터" in bc[62] and bc[63].startswith("2025 년")


# 별표 칸 번호(기준 장): 방문요양 수가는 30,150,60,180,90,210,120,240 순서
ORDER = ["30", "150", "60", "180", "90", "210", "120", "240"]
def won(n): return f"{n:,}"
def table_vals(year, first_amt, first_lim, suffix):
    d = {}
    for k, m in enumerate(ORDER):
        d[first_amt + 2 * k] = won(FEE["방문요양"][year][m]) + suffix
    for k, g in enumerate(["1", "2", "3", "4", "5"]):
        d[first_lim + (2 if suffix else 1) * k] = won(FEE["월한도액"][year][g])
    return d
BYUL = {}
BYUL.update({74: "(2026.01.01.부터)", 98: "(2026.01.01.부터)"})
BYUL.update(table_vals("2026", 80, 104, "원"))
BYUL.update({136: "(2027.01.01.부터)", 160: "(2027.01.01.부터)"})
BYUL.update(table_vals("2027", 142, 166, ""))
assert bc[80] == "16,940원" and bc[104] == "2,306,400" and bc[142] == "17,450" and bc[166] == "2,512,900" and bc[94] == "68,030원" and bc[156] == "70,080"

def bd6(v):
    x = str(v).strip()
    if not x: return ""
    x = x.split(".")[0]
    return x.zfill(6)

def dot(d):  # 2027-07-14 -> 2027. 07. 14
    y, m, dd = T({"x": d}, "x")[:10].split("-")
    return f"{y}. {m}. {dd}"

def fill(d):
    name = T(d, "수급자명")
    end = T(d, "계약기간_종료")[:10]
    addr = (T(d, "거주지_주소") + " " + T(d, "거주지_상세주소")).strip()
    phone = T(d, "수급자연락처")
    val = {
        9: name,
        12: T(d, "장기요양등급"),
        13: f"( {T(d, '장기요양인증번호')} )",
        15: bd6(d["생년월일"]),
        17: phone,
        19: (" " + addr) if addr else "",
        61: "2027.01.01.",
        62: bc[62].replace("2026. 01. 01부터 2027. 07. 14까지", f"{START}부터 {dot(end)}까지"),
        63: f"{CONTRACT_DATE[0]} 년    {CONTRACT_DATE[1]}  월   {CONTRACT_DATE[2]} 일 ",
    }
    val.update(BYUL)
    assert "2027. 07. 14까지" in bc[62]
    k = [-1]
    def sub(mm):
        k[0] += 1
        if k[0] in val:
            v = val[k[0]]
            return f"<CHAR>{escape(v)}</CHAR>" if v else "<CHAR/>"
        return mm.group(0)
    return CH.sub(sub, base), dict(name=name, end=end, grade=T(d, "장기요양등급"), valid_end=T(d, "유효기간_만료")[:10], phone=bool(phone))

out, info = [], []
for n, d in enumerate(targets):
    sec, i = fill(d)
    out.append(re.sub(r'<SECTION Id="\d+"', f'<SECTION Id="{n}"', sec, count=1)); info.append(i)
nh = head.replace(f'SecCnt="{len(secs)}"', f'SecCnt="{len(out)}"')
assert nh != head
open(out_path, "w", encoding="utf-8", newline="").write(nh + body[:idx[0]] + "".join(out) + tail)
json.dump(dict(targets=info, 해지일있음_포함=[T(d, "수급자명") for d in canc], 가족제외=len(fam)), open(out_path + ".info.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("생성", len(out), "명 | 가족 제외", len(fam), "| 해지일 있으나 포함", [T(d, "수급자명") for d in canc])
