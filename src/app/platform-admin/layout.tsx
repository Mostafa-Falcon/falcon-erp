import type { ReactNode } from 'react';
import { PlatformAdminFrame } from '@/components/platform-admin/PlatformAdminFrame';

export default function PlatformAdminLayout({ children }: { children: ReactNode }) {
  return <PlatformAdminFrame>{children}</PlatformAdminFrame>;
}
