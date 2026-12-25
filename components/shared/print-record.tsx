'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';

export function PrintRecord({ label, children, beforePrint }: { label: string; children: ReactNode; beforePrint?: () => Promise<boolean> }) {
  const [printing, setPrinting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [readAt, setReadAt] = useState('');
  const mounted = useRef(true);
  const busy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function print() {
    if (busy.current) return;
    busy.current = true;
    try {
      if (beforePrint) {
        setChecking(true);
        if (!(await beforePrint()) || !mounted.current) return;
      }
      flushSync(() => {
        setReadAt(new Date().toISOString());
        setPrinting(true);
      });
      window.print();
    } finally {
      busy.current = false;
      if (mounted.current) { setPrinting(false); setChecking(false); }
    }
  }
  return (
    <>
      <button
        type="button"
        className="min-h-11 rounded-lg border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50"
        disabled={checking}
        aria-busy={checking}
        onClick={print}
      >
        {checking ? '核對出貨資料中…' : label}
      </button>
      {printing &&
        createPortal(
          <div id="hq-paper">
            <style>
              {
                '@media screen{#hq-paper{display:none}}@media print{body > :not(#hq-paper){display:none!important}body,html{height:auto!important;overflow:visible!important}#hq-paper{color:black;background:white}#hq-paper p{padding:10px;border-bottom:1px solid #ccc;break-inside:avoid}}'
              }
            </style>
            <strong>FURMOSA HQ</strong>
            {beforePrint ? <p>資料核對時間（台灣）：{new Date(readAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })} · 出貨前以系統狀態為準</p> : null}
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
