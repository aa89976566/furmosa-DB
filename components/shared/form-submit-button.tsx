'use client';

import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';

export function FormSubmitButton({ children, pendingLabel = '儲存中…' }: {
  children: React.ReactNode;
  pendingLabel?: string;
}) {
  const { pending } = useFormStatus();
  const label = pending ? pendingLabel : children;
  return <Button size="lg" type="submit" disabled={pending} aria-busy={pending}
    aria-label={typeof label === 'string' ? label : undefined}>
    <span role="status" aria-live="polite">{label}</span>
  </Button>;
}
