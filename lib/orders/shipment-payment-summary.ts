const nt = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 });

export function shipmentMoney(value: string) {
  return /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))
    ? `NT$${nt.format(Number(value))}`
    : '待核對';
}

export function shipmentPaymentSummary(order: {
  status: string;
  paymentStatus: string;
  shippingFeeType: string;
  total: string;
  shippingFee: string;
}, shipmentStatus: string, requiresReview: boolean) {
  const total = shipmentMoney(order.total);
  const shipping = shipmentMoney(order.shippingFee);
  const feeKnown = shipping !== '待核對';
  const freightCod = order.shippingFeeType === 'cod';
  const separatelyPaid = order.shippingFeeType === 'prepaid' && shipping === 'NT$0';
  if (order.status === 'cancelled' || shipmentStatus === 'cancelled' || order.paymentStatus === 'refunded') {
    return { title: '出貨單已取消或退款', note: '請查閱訂單付款紀錄。', shipping, total, tone: 'neutral' };
  }
  if (requiresReview) {
    return { title: '付款待核對', note: '先在 HQ 核對入帳，再安排出貨。', shipping, total, tone: 'review' };
  }
  if (order.paymentStatus === 'cod' || freightCod) {
    const collect = order.paymentStatus === 'cod'
      ? total
      : order.paymentStatus === 'paid' ? shipping : '待核對';
    return {
      title: collect === '待核對' || collect === 'NT$0' ? '貨到付款金額待核對' : `貨到付款 ${collect}`,
      note: '請核對物流單上的代收金額。',
      shipping, total, tone: 'review',
    };
  }
  if (order.paymentStatus === 'paid') {
    return {
      title: '已付清，無須再收款',
      note: separatelyPaid ? '運費已另行收取。' : !feeKnown ? '運費明細待核對。'
        : shipping === 'NT$0' ? '這筆訂單運費 NT$0。' : `運費 ${shipping} 已隨訂單付清。`,
      shipping: separatelyPaid ? '已另收' : shipping, total, tone: 'paid',
    };
  }
  return {
    title: '付款待核對',
    note: '請先確認 HQ 入帳與待收金額，再安排出貨。',
    shipping: separatelyPaid ? '已另收' : shipping, total, tone: 'review',
  };
}
