'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Role } from '@/lib/types';

export function Nav({ role, outbox, firing }: { role: Role; outbox: boolean; firing: number }) {
  const pathname = usePathname();
  const items = [
    { href: '/overview', label: 'Overview', show: true },
    { href: '/alerts', label: 'Alerts', show: true, badge: firing },
    { href: '/admin', label: 'Admin', show: role === 'admin' },
    { href: '/outbox', label: 'Outbox', show: outbox },
  ];
  return (
    <nav className="nav">
      {items
        .filter((i) => i.show)
        .map((i) => {
          const active = pathname === i.href || pathname.startsWith(`${i.href}/`) || (i.href === '/overview' && pathname.startsWith('/checks'));
          return (
            <Link key={i.href} href={i.href} className={active ? 'nav-link active' : 'nav-link'}>
              <span>{i.label}</span>
              {i.badge ? <span className="nav-badge">{i.badge}</span> : null}
            </Link>
          );
        })}
    </nav>
  );
}
