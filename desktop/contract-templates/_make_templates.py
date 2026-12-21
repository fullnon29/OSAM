# -*- coding: utf-8 -*-
"""작년 계약서(.hml)에서 개인정보를 뺀 한 장짜리 양식 2개를 만듭니다. (해마다 양식을 새로 뜰 때 사용)
사용: python _make_templates.py <근로계약서.hml> <수급자변경계약서.hml>
 - 첫 장만 쓰고, 이름·주민번호·인정번호·연락처·계좌를 가명으로 바꿉니다.
 - 출력: staff-hourly.hml, recipient-change.hml (이 폴더). 한 장이라 SecCnt="1".
"""
import re, sys, os
here = os.path.dirname(os.path.abspath(__file__))

def first_section(path):
    s = open(path, encoding="utf-8", newline="").read()
    bi = s.find("<BODY>")
    head, body = s[:bi], s[bi:]
    idx = [m.start() for m in re.finditer(r"<SECTION ", body)]
    end = body.rfind("</SECTION>") + len("</SECTION>")
    sec = body[idx[0]:idx[1] if len(idx) > 1 else end]
    tail = body[end:]
    head = re.sub(r'SecCnt="\d+"', 'SecCnt="1"', head)
    return head, sec, tail

def put(sec, old, new):
    assert old in sec, old
    return sec.replace(old, new)

CHARS = re.compile(r"<CHAR>(.*?)</CHAR>", re.S)

# --- 직원 근로계약서
head, sec, tail = first_section(sys.argv[1])
c = CHARS.findall(sec)
name = re.search(r"라 함\)과\s*(\S+)\s*\(이하", c[1]).group(1)
sec = sec.replace(name, "홍길동")
rrn = re.search(r"\d{6}-\d{7}", sec).group(0); sec = sec.replace(rrn, "000000-0000000")
sec = re.sub(r"\(연락처: [\d-]+ \)", "(연락처: 010-0000-0000 )", sec)
sec = re.sub(r"<CHAR>   \([^<]*,홍길동 \)</CHAR>", "<CHAR>   ( 은행,계좌번호,홍길동 )</CHAR>", sec)
open(os.path.join(here, "staff-hourly.hml"), "w", encoding="utf-8", newline="").write(head + "<BODY>" + sec + tail)

# --- 수급자 변경계약서
head, sec, tail = first_section(sys.argv[2])
c = CHARS.findall(sec)
i = c.index("성 명"); name = c[i + 1]
sec = sec.replace(name, "홍길동")
sec = put(sec, f"<CHAR>{c[i + 5]}</CHAR>", "<CHAR>( L0000000000 )</CHAR>")
sec = put(sec, f"<CHAR>{c[i + 7]}</CHAR>", "<CHAR>000000</CHAR>")
sec = put(sec, f"<CHAR>{c[i + 9]}</CHAR>", "<CHAR>010-0000-0000</CHAR>")
sec = put(sec, f"<CHAR>{c[i + 11]}</CHAR>", "<CHAR> 부산광역시 연제구 연수로 1</CHAR>")
open(os.path.join(here, "recipient-change.hml"), "w", encoding="utf-8", newline="").write(head + "<BODY>" + sec + tail)
print("ok")
