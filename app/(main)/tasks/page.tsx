import { redirect } from 'next/navigation';

// All historical tasks use the same interactive HQ Kanban as Today Work.
export default function TasksPage() {
  redirect('/dashboard?view=operations&role=all&history=1');
}
