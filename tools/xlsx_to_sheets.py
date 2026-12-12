#!/usr/bin/env python3
"""本機測試用：把拉班總表 xlsx 轉成「各分頁原始值」JSON，格式與 Apps Script getDisplayValues() 相同。
用法：python3 tools/xlsx_to_sheets.py 拉班總表.xlsx sheets.json"""
import json, sys
import openpyxl

def disp(v):
    if v is None: return ""
    if isinstance(v, float) and v.is_integer(): return str(int(v))
    return str(v)

wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
out = {ws.title: [[disp(c) for c in row] for row in ws.iter_rows(values_only=True)] for ws in wb}
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)
print("分頁：", ", ".join(out))
