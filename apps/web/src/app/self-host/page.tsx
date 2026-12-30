import { PublicLayout } from '@/components/public-layout';
import { PRODUCT_NAME } from '@/lib/brand';

export const metadata = { title: `Self-host · ${PRODUCT_NAME}` };

export default function SelfHost() {
  return (
    <PublicLayout title="Run it on your own server">
      <p>{PRODUCT_NAME} is open source (AGPL-3.0-only). It needs no platform cloud service and sends no telemetry.</p>
      <h2>Requirements</h2>
      <p>Linux with Docker Engine and Compose 2.24.4 or later, and Node 24 for the setup scripts.</p>
      <h2>First start</h2>
      <pre className="overflow-x-auto rounded-control border border-line p-3 text-sm" tabIndex={0} aria-label="Commands for the first start">{`node scripts/init-env.mjs
docker compose up -d --build --wait
docker compose exec api node apps/api/dist/bootstrap-token.js`}</pre>
      <p>Open <code>/setup</code> with the printed token. Back up the <code>.env</code> file apart from the database: it holds the keys.</p>
      <h2>Before real data</h2>
      <p>This is an experimental alpha. Its release gates are not all closed; until they are, use synthetic data only. See <code>RELEASE-GATES.md</code>.</p>
    </PublicLayout>
  );
}
