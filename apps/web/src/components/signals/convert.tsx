'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Choice, Field, Form } from '@/components/ui/form';
import { ApiError, api } from '@/lib/api';
import type { Signal } from '@/lib/signals';

interface Company {
  id: string;
  name: string;
}

/** Links the event to a new or existing company. A similar name is for the person to decide. No contact is created. */
export function Convert({ base, signal, onClose, onConverted }: { base: string; signal: Signal; onClose: () => void; onConverted: (name: string) => Promise<void> }) {
  const [similar, setSimilar] = useState<Company>();
  const [found, setFound] = useState<Company[]>();
  const [entered, setEntered] = useState<Record<string, string>>({});

  async function send(body: unknown) {
    const company = await api<Company>('POST', `${base}/signals/${signal.id}/convert`, body);
    await onConverted(company.name);
  }

  function newCompany({ name, domain, country }: Record<string, string>) {
    return {
      name,
      ...(domain?.trim() ? { domain: domain.trim() } : {}),
      ...(country?.trim() ? { country: country.trim().toUpperCase() } : {}),
    };
  }

  async function create(data: Record<string, string>) {
    setEntered(data);
    try {
      await send(newCompany(data));
    } catch (e) {
      const id = e instanceof ApiError && e.code === 'possible_duplicate' ? /[0-9a-f-]{36}/.exec(e.message)?.[0] : undefined;
      if (!id) throw e;
      setSimilar(await api<Company>('GET', `${base}/companies/${id}`));
    }
  }

  return (
    <Dialog open title="Convert to a company" onClose={onClose}>
      <p className="text-sm break-words">{signal.title}</p>
      {similar ? (
        <Form
          submit={`Link to ${similar.name}`}
          onSubmit={() => send({ companyId: similar.id })}
          secondary={
            <Button variant="secondary" onClick={() => void send({ ...newCompany(entered), confirmNew: true }).catch(() => setSimilar(undefined))}>
              Create a separate company
            </Button>
          }
        >
          <p className="text-sm break-words">A company named {similar.name} already exists. Is this the same one?</p>
        </Form>
      ) : (
        <Form submit="Create company" onSubmit={create}>
          <Field label="Company name" name="name" maxLength={200} defaultValue={entered.name} />
          <Field label="Website domain (optional)" name="domain" maxLength={253} required={false} defaultValue={entered.domain} />
          <Field label="Country code (optional)" name="country" maxLength={2} pattern="[A-Za-z]{2}" required={false} defaultValue={entered.country} />
        </Form>
      )}
      {!similar && (
        <Form
          submit="Find companies"
          onSubmit={async ({ search }) => setFound((await api<{ items: Company[] }>('GET', `${base}/companies?limit=20&q=${encodeURIComponent(search ?? '')}`)).items)}
        >
          <Field label="Or search existing companies" name="search" maxLength={100} />
        </Form>
      )}
      {!similar && found && (
        <Form
          submit="Link to company"
          onSubmit={async ({ companyId }) => {
            if (!companyId) throw new Error('No company was found');
            await send({ companyId });
          }}
        >
          <Choice label="Company found" name="companyId">
            {found.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
            {found.length === 0 && <option value="">None found</option>}
          </Choice>
        </Form>
      )}
      <Button variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    </Dialog>
  );
}
