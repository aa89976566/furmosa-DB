# 匠寵 LINE v11-C8 會員中心統整｜#830 / draft #831
本地隔離候選，非正式部署。真實 Claude R70–73 凍結、R74 去敏證據複審認可；不得據此建立正式會員、切換選單、合併或發布。v1–v10.1 歷史保留；僅舊 C1–C3 的重複會員入口及舊圖核准由 C8 取代，C4–C7 停點不動。

- 逛匠寵、會員中心、換罐與服務。訪客及已綁定同一張會員選單；「會員資料」唯一入口，當前會員 tab 為不觸發 action 的狀態區。shop/refill 原 JSON byte 保留；club/member 各刪一重複 fm_card 區、hero displayText 統一，其他 action/bounds 不變。
- 會員身份由既有真實 resolver 重查；已連結者回原卡，未連結者一張原生 Flex 三原動作。官網登入不自動綁定，原人工核對與第一次 LINE 服務入口保留。沒有帳號合併、身份擴權或資料寫入。
- 原照／裁切不變（沿用 v10.1 Stage B SHA 源照證據；shop/refill 下方 y>=352 decoded RGB 完全相同）。小黃花使用原已核實的商品照，推送前必須重新核實活動有效，不印價格日期。
- 33 active／2 intentional inert；全 16,860,000 px，16,289,544 active、570,456 inert，無非預期 gap／overlap；165 角中心及 105464 seam checks。42 實際文字框，nominal contrast min9.72。JPEG 2500×1686／≤1MB，無私有 metadata。疊圖只供檢查。
- 實際候選選單測試 VM 9/9；guest 原 handler+實際 resolver/finder VM 9/9（linked 原 builder mock，不是真 LINE）、4/4 source contract（原三測試原文完整保留，只附加一測試）。P0 意圖原型 19/19 是不同版本合成 DOM 測試，不進 PR。320/375 靜態，未實際LINE驗證、未驗真瀏覽器、未有新 CI。
- R74 接受深棕底白字作為主按鈕可讀性例外（品牌黃 header）。Guest 逐字確認：已有官網會員，請不要重複註冊。申請綁定由客服協助核對，不會立即完成。官網登入不等同 LINE 已綁定。
- 推送須命親看新的三頁與guest卡、精確固定main、C8b exact blobs 明確核准；新CI；合併／正式發布／官方menu切換各自另行核准。若基準前進或衝突先停，禁止強推。C8回復為丟棄隔離候選。舊 v10.1 六hash不再要求。
- HEAD a169342a6abbe5b2d532d461cc5a05114477a09a，main d024032964cd7f3840703bc9703bb4c76637a2d9，舊 CI 52132240159 限舊SHA。無新CI，未提交或推送。

## 本地候選資產 SHA-256
- club.jpg `aeee74f1b9e4b556910aa13df72c91e7d03f90be02534e0a5a0c8afc9776ab19`
- club.json `8d1539011ed5799ad521239ae6b956e7079a91572b347006ce0bb794250426d0`
- hit-bounds.png `93344c0d9ea4ce43547f45a276f30f228660d3c207f6c59f46105a3f494a725d`
- member.jpg `aeee74f1b9e4b556910aa13df72c91e7d03f90be02534e0a5a0c8afc9776ab19`
- member.json `291aff5c08ba8c8690843ddb7cde06d9cac13a24aa96218f4e5b91061e717cbc`
- refill.jpg `72d6a6c30fc875dbe2109053909ded3fa09bc0e8ab3f493a3273dae64a54e810`
- refill.json `81e6dcb406ac4d74b4c265196237ebec3282e806b929c17c82a3074217ab91ed`
- shop.jpg `b17741501a02187f430a55a89a7cfd5fd46d9c133883dd8f4e4e1ea58ece8a09`
- shop.json `9ace2b105e9888849f70892128a0de78b30a7a5b1bfdee894e34c76e0bbf1e10`

- R75 文字更正：實際 linked 僅會員服務摘要，非條碼或出示核銷卡。共用 hero 改為「會員資料／登入註冊・查看會員服務／查看會員資料」，兩 JSON 只改 hero displayText；既有行為與身份不變。
