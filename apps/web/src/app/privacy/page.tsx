import { PublicLayout } from '@/components/public-layout';
import { PRODUCT_NAME } from '@/lib/brand';

export const metadata = { title: `Privacy · ${PRODUCT_NAME}` };

export default function Privacy() {
  return (
    <PublicLayout title="Privacy">
      <p>Whoever runs this installation is responsible for the personal data in it. The project that wrote the software receives none of it.</p>
      <p className="rounded-control border border-line p-3 text-sm">This page describes what the software stores. It is not the operator’s privacy notice and it has not had legal review.</p>
      <h2>What the software stores</h2>
      <ul>
        <li>Accounts of its users: name, email, password hash and sessions.</li>
        <li>Business contacts: name, work email, job title, company, country, source, basis and collection date.</li>
        <li>Records of processing and permission, messages and replies, and a blocklist of those who asked not to be contacted.</li>
        <li>Audit, job and run records.</li>
      </ul>
      <h2>Where it goes</h2>
      <p>Nowhere unless the operator configures it: an AI provider or runner, a live source, an outgoing webhook or a mail server for account messages.</p>
      <h2>Your requests</h2>
      <p>To see, correct, export or erase what is held about you, or to object to being contacted, ask the operator of this installation. Every campaign message also carries a link that stops further messages.</p>
    </PublicLayout>
  );
}
