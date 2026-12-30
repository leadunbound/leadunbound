import { PublicLayout } from '@/components/public-layout';
import { PRODUCT_NAME } from '@/lib/brand';

export const metadata = { title: `Documentation · ${PRODUCT_NAME}` };

export default function Docs() {
  return (
    <PublicLayout title="Documentation">
      <p>The full guides are in the <code>docs</code> folder of the source you installed from.</p>
      <h2>Using the application</h2>
      <ul>
        <li>Describe your company and offer under Company knowledge, then the customers you look for in an agent.</li>
        <li>Add leads by hand, by CSV file or through your own signed webhook.</li>
        <li>Review leads, record why you may contact each person, and approve every message before it can be sent.</li>
        <li>Set the sending window: messages go out only then, by the clock of your time zone.</li>
      </ul>
      <h2>What this version does not do</h2>
      <ul>
        <li>It does not send campaign or reply email to real recipients. Outreach reaches a local test mail server only.</li>
        <li>No hosted AI provider and no vendor command line tool has been verified.</li>
        <li>It does not track opens or meetings, and estimates no results.</li>
      </ul>
      <h2>Guides for operators</h2>
      <ul>
        <li><code>INSTALL.md</code>: installing, health checks, demo data.</li>
        <li><code>HTTPS.md</code>: a networked installation.</li>
        <li><code>EMAIL.md</code>: account mail through your own server.</li>
        <li><code>BACKUP-RESTORE.md</code>: backup, restore and upgrade.</li>
        <li><code>OPERATOR-RECOVERY.md</code>: recovering ownership.</li>
      </ul>
    </PublicLayout>
  );
}
