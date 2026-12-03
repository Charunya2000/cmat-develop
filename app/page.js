import { redirect } from 'next/navigation';

// Root route redirects to Intake agent by default
export default function Home() {
  redirect('/intake');
}
