# Award-Recipient-Coordination
典禮拉班行政作業-2-給拉班人員

拉班助手：讓拉班工作人員用手機依梯次找受獎人、查席位與全部得獎資料。

- `tools/convert.py`：把拉班總表 xlsx 轉成 `data.json`，並列出資料待確認項目
- `app/index.html`：手機網頁（讀同目錄的 `data.json`）
- `docs/PLAN.md`：系統規劃

```bash
pip install openpyxl
python3 tools/convert.py 拉班總表.xlsx app/data.json
cd app && python3 -m http.server 8000   # 開 http://localhost:8000
```

受獎人資料含個人姓名，xlsx 與 data.json 已列入 .gitignore，請勿 commit。
