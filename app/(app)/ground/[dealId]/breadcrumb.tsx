import Link from 'next/link';
import { SwoopPill } from '@/components/ui/swoop-pill';
import type { GroundDetail } from '@/src/mock';

export function Breadcrumb({
  detail,
  departmentName,
}: {
  detail: GroundDetail;
  departmentName: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <nav className="flex items-center gap-2 text-sm text-ink-faint">
        <Link href="/sky" className="hover:text-ink">
          Sky
        </Link>
        <span>/</span>
        <Link href={`/canopy/${detail.department}`} className="hover:text-ink">
          {departmentName}
        </Link>
        <span>/</span>
        <span className="text-ink">{detail.title}</span>
      </nav>
      <div className="flex items-center gap-2">
        <SwoopPill direction="up" href={`/canopy/${detail.department}`}>
          Soar to {departmentName}
        </SwoopPill>
        <SwoopPill direction="up" href="/sky">
          Soar to Sky
        </SwoopPill>
      </div>
    </div>
  );
}
