import './globals.css';
import './qa.css';
import ShellLayout from '../components/layout/ShellLayout';

export const metadata = {
  title: 'Kaiser Permanente · CMAT AI Assistant',
  description: 'CMAT Agent for RFP Processing',
  icons: { icon: '/favicon.svg' },
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <ShellLayout>{children}</ShellLayout>
      </body>
    </html>
  );
}
