# Award-Recipient-Coordination
典禮拉班行政作業-2-給拉班人員

拉班助手：讓拉班工作人員用手機依梯次或負責區域找受獎人、查席位與全部得獎資料，多人即時同步、斷網可用。

- `app/`：手機 App（PWA）。`model.js` 整理資料，`app.js` 畫面與同步，`sw.js` 離線
- `apps-script/Code.gs`：Google 試算表後端
- `tools/`：本機測試用（假後端、xlsx 轉換）
- `docs/SETUP.md`：安裝步驟　`docs/PLAN.md`：系統規劃

受獎人資料含個人姓名，xlsx 與任何 json 資料檔已列入 .gitignore，請勿 commit。
