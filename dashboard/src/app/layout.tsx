import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DevBridge MCP — Remote Developer Control Plane',
  description: 'One PowerShell Command. Any AI. Your Full Dev Machine.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased bg-[#07090f] text-slate-100">{children}</body>
    </html>
  );
}
