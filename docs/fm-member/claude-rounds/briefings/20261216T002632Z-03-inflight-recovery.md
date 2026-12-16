# 03 撤銷後回復與在途讀取｜去識別前審

只讀審查。合成帳本已能區分撤銷、同一帳號重新綁定的代次與重送。既有測試分別檢查再次請求與模擬工作階段欄位改動。尚缺以同一份帳本在讀取過程完成撤銷、再次驗證綁回及重送，並同時檢查先前已準備好的輸出。請只評估新增隔離測試，禁止正式資料、憑證、資料庫、權限、發送及部署。

既有節錄
- binding-ledger.mjs 使用 row.generation !== generation || row.subject !== subject 判斷 stale，成功後遞增 generation。
- order-history.mjs 使用 ledger.matches(intent) === true，讀取及釋出時重查。
- member-benefits.mjs 會 await source.readPoints(owner)，接著 current()，最後釋出前再次 current()。
- 重用 welcome-fixture、simulateEnrollment、prepareHistory 與 prepareMemberBenefits。模擬舊帳號在讀取完成前失去資格，後續本人驗證成功的新登入仍可看到原權益。

請針對上述證據逐題作答，每題標註高、中或低信心與理由。
1. 撤銷後又綁回同帳號，舊請求與重送最可能漏掉什麼身分、權限或一致性風險？
2. 最小可驗證、可回滾的測試及正反對照應包含什麼？
3. 哪些假設必須拒絕、改唯讀或等待核准？尤其是單程序模擬與真正傳送之間的差距。
