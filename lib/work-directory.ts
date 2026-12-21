export type Destination = readonly [label: string, href: string, platform: 'HQ' | '官網' | 'Shopify' | 'Trello'];
export type WorkGroup = { id: string; title: string; items: Destination[] };

export function boardLinks(value?: string) {
  const keys = value?.split(',');
  if (!keys || keys.length !== 2 || !keys.every(key => /^[A-Za-z0-9]{8}$/.test(key))) return [];
  return keys.map(key => 'https://trello.com/b/' + key);
}

export function workDirectory(boards: string[]): WorkGroup[] {
  const admin = 'https://admin.shopify.com/store/gt3bch-em';
  return [
    { id: 'content', title: '官網與文章', items: [
      ['編輯文章、查看草稿', admin + '/content/articles', 'Shopify'],
      ['編輯官網一般頁面', admin + '/pages', 'Shopify'],
      ['查看匠子閱寵', 'https://furmosa.com/blogs/jiang-zi-yue-chong', '官網'],
      ['查看官網首頁', 'https://furmosa.com/', '官網'],
    ] },
    { id: 'stores', title: '合作店家', items: [
      ['審核新店家申請', '/reviews', 'HQ'],
      ['查通路店家、出貨與庫存', '/merchants', 'HQ'],
      ['處理寄賣結算', '/merchants/settlements', 'HQ'],
      ['查看合作申請頁', 'https://furmosa.com/pages/partner', '官網'],
    ] },
    { id: 'members', title: '會員與客戶', items: [
      ['查官網顧客名單', admin + '/customers', 'Shopify'],
      ['查 HQ 客戶與訂單', '/customers', 'HQ'],
      ['管理訂閱合約', '/subscriptions', 'HQ'],
      ['查看官網會員中心', 'https://furmosa.com/account', '官網'],
    ] },
    { id: 'refill', title: '環保計畫・換罐', items: [
      ['查換罐會員', '/jar-exchange/members', 'HQ'],
      ['管理換罐據點', '/jar-exchange/stores', 'HQ'],
      ['查換罐點數紀錄', '/jar-exchange/manage?tab=ledger', 'HQ'],
      ['查店家核銷報表', '/admin/store-report', 'HQ'],
    ] },
    { id: 'sales', title: '商品與訂單', items: [
      ['查貨源、訂購連結與供應商', '/inventory/supply', 'HQ'],
      ['登記訂單備貨進度', '/inventory/supply?tab=orders', 'HQ'],
      ['檢查商品貨源與成本', '/products/health', 'HQ'],
      ['查庫存與盤點', '/inventory', 'HQ'],
      ['查全部訂單', '/orders?work=all', 'HQ'],
      ['處理待出貨訂單', '/shipments?status=pending', 'HQ'],
    ] },
    { id: 'team', title: '團隊與專案', items: [
      ['分配今日工作', '/dashboard?view=operations', 'HQ'],
      ['查看完整任務看板', '/tasks', 'HQ'],
      ...(boards.length === 2 ? [
        ['開啟團隊看板', boards[0], 'Trello'],
        ['跟進店家開發', boards[1], 'Trello'],
      ] as Destination[] : [['開啟我的看板', 'https://trello.com/u/me/boards', 'Trello'] as Destination]),
    ] },
  ];
}
