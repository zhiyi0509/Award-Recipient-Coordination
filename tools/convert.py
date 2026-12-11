#!/usr/bin/env python3
"""把「拉班總表.xlsx」轉成拉班系統用的 data.json，並輸出資料核對報告。

用法：
    python3 tools/convert.py 拉班總表.xlsx data/data.json

規則（依總表「說明與核對」分頁）：
- 受獎編號 = 獎項代號-梯次-序，例如 B-12-9
- 席位 = 同一人各獎項中最早出現的編號（座位上貼的就是這個號碼）
- 重複編號欄 = 同一人的其他獎項編號 → 用來把同一個人串起來
"""
import json
import re
import sys
from collections import defaultdict, OrderedDict

import openpyxl

CODE_RE = re.compile(r"^([A-Z])-(\d+)-(\d+)$")
ABSENT_RE = re.compile(r"(不出席|無法出席|請假|缺席)")

# 各分頁「備註」欄實際代表的意義（顯示用）
NOTE_LABEL = {
    "B": "協會", "D": "接引人數", "E": "共修金額", "F": "獎別",
    "H": "職稱", "I": "植樹", "J": "督導區", "N": "",
}


def s(v):
    if v is None:
        return ""
    return str(v).strip()


def parse_code(text):
    """'優秀銅獎B-1梯\\nB-1-3' -> 'B-1-3'；'B-1-1' -> 'B-1-1'；其他 -> None"""
    t = s(text)
    if not t:
        return None
    last = t.split("\n")[-1].strip()
    return last if CODE_RE.match(last) else None


def batch_of(code):
    m = CODE_RE.match(code)
    return f"{m.group(1)}-{m.group(2)}" if m else None


def code_key(code):
    m = CODE_RE.match(code)
    return (m.group(1), int(m.group(2)), int(m.group(3)))


def batch_title(raw):
    """'優秀分會\\n銅獎\\n共18人\\nB-1梯' -> '優秀分會 銅獎'"""
    lines = [l.strip() for l in s(raw).split("\n") if l.strip()]
    keep = [l for l in lines
            if not re.match(r"^[A-Z]-\d+梯$", l) and not re.search(r"\d+人$", l)]
    return " ".join(keep)


class Builder:
    def __init__(self):
        self.awards = []          # 每一筆受獎紀錄
        self.batch_titles = {}    # 'B-1' -> 標題
        self.batch_declared = {}  # 'B-1' -> 梯次欄寫的人數
        self.links = []           # (code_a, code_b) 同一人
        self.issues = []

    def add(self, *, code, name, unit, seat, repeats, note, note_label,
            items, sheet, row, extra=None, role=None):
        if not code or not CODE_RE.match(code):
            return
        extra_txt = " ".join(x for x in (extra or []) if x)
        absent = bool(ABSENT_RE.search(" ".join([note, extra_txt])))
        a = {
            "code": code, "batch": batch_of(code), "name": name, "unit": unit,
            "seat": seat or code, "note": note, "noteLabel": note_label,
            "items": items, "role": role or "", "absent": absent,
            "absentText": (ABSENT_RE.search(" ".join([note, extra_txt])).group(1)
                           if absent else ""),
            "src": f"{sheet}!列{row}",
        }
        self.awards.append(a)
        self.links.append((code, a["seat"]))
        for r in repeats:
            self.links.append((code, r))

    def set_title(self, code, raw):
        b = batch_of(code)
        if raw and b and b not in self.batch_titles:
            self.batch_titles[b] = batch_title(raw)
            m = re.search(r"(\d+)人", raw)
            self.batch_declared[b] = int(m.group(1)) if m else None


def header_index(ws):
    return [s(c.value) for c in ws[2]]


def read_generic(ws, b, letter):
    """A, B, D, E, F, G, H, I 這類單欄分頁。"""
    hdr = header_index(ws)
    i_note = hdr.index("備註")
    i_items = hdr.index("頒發物品")
    i_rep = [i for i, h in enumerate(hdr) if h.startswith("重複編號")]
    last_unit, last_batch, title_raw = "", None, ""
    for r_idx, row in enumerate(ws.iter_rows(min_row=3, values_only=True), start=3):
        row = list(row) + [None] * 30
        code = s(row[4])
        if not CODE_RE.match(code):
            continue
        if s(row[2]):
            title_raw = s(row[2])
        b.set_title(code, title_raw)
        bt = batch_of(code)
        unit = s(row[5])
        if unit:
            last_unit = unit
        elif bt == last_batch and letter in ("A",):
            unit = last_unit  # A 精緻化：同一分會多人只寫第一列
        last_batch = bt
        reps, extras = [], []
        for i in i_rep:
            c = parse_code(row[i])
            if c:
                reps.append(c)
            elif s(row[i]):
                extras.append(s(row[i]))
        extras += [s(x) for x in row[i_items + 1:i_items + 4] if s(x)]
        b.add(code=code, name=s(row[6]), unit=unit, seat=s(row[3]), repeats=reps,
              note=s(row[i_note]), note_label=NOTE_LABEL.get(letter, ""),
              items=s(row[i_items]), sheet=ws.title, row=r_idx, extra=extras)


def read_jk(ws, b):
    title_raw = ""
    for r_idx, row in enumerate(ws.iter_rows(min_row=3, values_only=True), start=3):
        row = list(row) + [None] * 30
        if s(row[2]):
            title_raw = s(row[2])
        unit = s(row[5])
        jcode = s(row[4])
        if CODE_RE.match(jcode):
            b.set_title(jcode, title_raw)
            reps, extras = [], []
            for i in range(8, 14):
                c = parse_code(row[i])
                if c:
                    reps.append(c)
                elif s(row[i]):
                    extras.append(s(row[i]))
            kind = s(row[7])  # 聘任/儲備/追聘
            b.add(code=jcode, name=s(row[6]), unit=unit, seat=s(row[3]), repeats=reps,
                  note=s(row[14]), note_label="督導區" if kind == "追聘" else "",
                  items=s(row[15]), sheet=ws.title, row=r_idx, extra=extras,
                  role=("現任會長・" + kind) if kind != "追聘" else "追聘督導")
        kcode = s(row[18])
        if CODE_RE.match(kcode):
            b.set_title(kcode, title_raw)
            reps = [c for c in (parse_code(row[i]) for i in range(20, 23)) if c]
            extras = [s(row[i]) for i in range(20, 23) if s(row[i]) and not parse_code(row[i])]
            b.add(code=kcode, name=s(row[19]), unit=unit, seat=s(row[17]), repeats=reps,
                  note=s(row[23]), note_label="", items="", sheet=ws.title, row=r_idx,
                  extra=extras, role="新任會長")
            if CODE_RE.match(jcode):
                b.pairs.append((jcode, kcode))


def read_lmn(ws, b):
    title_raw = ""
    for r_idx, row in enumerate(ws.iter_rows(min_row=3, values_only=True), start=3):
        row = list(row) + [None] * 30
        if s(row[2]):
            title_raw = s(row[2])
        area = s(row[5])
        lcode = s(row[4])
        rep_l = [c for c in (parse_code(row[i]) for i in range(15, 18)) if c]
        rep_r = [c for c in (parse_code(row[i]) for i in range(18, 21)) if c]
        if lcode.startswith("L-"):
            b.set_title(lcode, title_raw)
            b.add(code=lcode, name=s(row[6]), unit=area, seat=s(row[3]), repeats=rep_l,
                  note=s(row[7]), note_label="", items=s(row[8]), sheet=ws.title,
                  row=r_idx, role="現任督導長")
            mcode = s(row[11])
            if CODE_RE.match(mcode):
                b.set_title(mcode, title_raw)
                b.add(code=mcode, name=s(row[12]), unit=area, seat=s(row[10]),
                      repeats=rep_r, note=s(row[13]), note_label="", items=s(row[14]),
                      sheet=ws.title, row=r_idx, role="新任督導長")
                b.pairs.append((lcode, mcode))
        elif lcode.startswith("N-"):
            b.set_title(lcode, title_raw)
            b.add(code=lcode, name=s(row[12]), unit=area, seat=s(row[3]), repeats=rep_r,
                  note=s(row[13]), note_label="", items=s(row[14]), sheet=ws.title,
                  row=r_idx, role="督導長聘任")


def stage_order(wb):
    """依總表的列順序決定上台梯次順序。"""
    order = []
    for row in wb["總表"].iter_rows(min_row=3, values_only=True):
        c = s(row[4])
        if CODE_RE.match(c):
            bt = batch_of(c)
            if bt not in order:
                order.append(bt)
    return order


def main(src, dst):
    wb = openpyxl.load_workbook(src)
    b = Builder()
    b.pairs = []
    for ws in wb:
        letter = ws.title[0]
        if ws.title in ("總表", "說明與核對"):
            continue
        if ws.title.startswith("J-K"):
            read_jk(ws, b)
        elif ws.title.startswith("L-M-N"):
            read_lmn(ws, b)
        elif re.match(r"^[A-Z]-", ws.title):
            read_generic(ws, b, letter)

    # ---- 串同一個人（union-find）----
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    known = {a["code"] for a in b.awards}
    for x, y in b.links:
        if y not in known:
            if y != x:
                b.issues.append({"type": "編號不存在", "detail": f"{x} 的席位/重複編號指向 {y}，但找不到這筆受獎紀錄"})
            continue
        parent[find(x)] = find(y)

    groups = defaultdict(list)
    for a in b.awards:
        groups[find(a["code"])].append(a)

    people = []
    for i, (_, aws) in enumerate(sorted(groups.items(), key=lambda kv: min(code_key(a["code"]) for a in kv[1]))):
        aws.sort(key=lambda a: code_key(a["code"]))
        names = OrderedDict((a["name"], 1) for a in aws if a["name"])
        seats = OrderedDict((a["seat"], 1) for a in aws)
        pid = f"p{i+1}"
        for a in aws:
            a["pid"] = pid
        people.append({"id": pid, "name": " / ".join(names) or "（姓名待補）",
                       "seat": next(iter(seats)), "codes": [a["code"] for a in aws]})
        if len(names) > 1:
            b.issues.append({"type": "同一人姓名不一致", "detail": "、".join(f"{a['code']}={a['name']}" for a in aws)})
        if len(seats) > 1:
            b.issues.append({"type": "同一人席位不一致", "detail": "、".join(f"{a['code']}→席位{a['seat']}" for a in aws)})
        if not names:
            b.issues.append({"type": "姓名空白", "detail": "、".join(a["code"] for a in aws)})

    # 同名不同人（提醒現場別找錯人）
    by_name = defaultdict(set)
    for a in b.awards:
        if a["name"]:
            by_name[a["name"]].add(a["pid"])
    for n, pids in by_name.items():
        if len(pids) > 1:
            b.issues.append({"type": "同名不同人", "detail": f"{n}：{len(pids)} 位（系統已分開，請現場核對單位）"})

    order = stage_order(wb)
    for bt in sorted({a["batch"] for a in b.awards}, key=lambda x: (x[0], int(x.split('-')[1]))):
        if bt not in order:
            order.append(bt)
    batches = []
    for idx, bt in enumerate(order):
        mem = sorted([a for a in b.awards if a["batch"] == bt], key=lambda a: code_key(a["code"]))
        if not mem:
            continue
        dec = b.batch_declared.get(bt)
        if dec is not None and dec != len(mem):
            b.issues.append({"type": "梯次人數不符", "detail": f"{bt} 梯次欄寫 {dec} 人，實際 {len(mem)} 筆"})
        batches.append({"id": bt, "order": idx + 1, "title": b.batch_titles.get(bt, bt),
                        "count": len(mem), "absent": sum(a["absent"] for a in mem)})

    empty_sheets = [ws.title for ws in wb if ws.max_row <= 2 and re.match(r"^[A-Z]-", ws.title)]
    for t in empty_sheets:
        b.issues.append({"type": "分頁無資料", "detail": f"{t}（資料待補）"})

    out = {"title": s(wb["總表"]["A1"].value) or "拉班總表", "batches": batches,
           "awards": sorted(b.awards, key=lambda a: code_key(a["code"])),
           "people": people, "pairs": b.pairs, "issues": b.issues}
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"梯次 {len(batches)}、受獎紀錄 {len(b.awards)}、受獎人 {len(people)}、待確認 {len(b.issues)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
