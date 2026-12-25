'use client';
import { useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';

export function PrintRecord({ label, children }: { label: string; children: ReactNode }) {
  const [printing, setPrinting] = useState(false);
  return (
    <>
      <button
        type="button"
        className="min-h-11 rounded-lg border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted"
        onClick={() => {
          flushSync(() => setPrinting(true));
          try {
            window.print();
          } finally {
            setPrinting(false);
          }
        }}
      >
        {label}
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
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
