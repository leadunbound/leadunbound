import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, ROLE_PERMISSION, can, queueMessageSchema, type Permission } from '@osp/shared';
import { createAuth, hashToken, newToken, normalizeEmail } from '@osp/auth';
import type { PrismaClient } from '@osp/database';

describe('role matrix (ADR-020)', () => {
  const sendingAndSecrets: Permission[] = ['credentials.manage', 'outreach.approve', 'campaign.activate'];
  const ownerOnly: Permission[] = ['billing.manage', 'workspace.delete', 'ownership.manage', 'admins.manage'];

  it('never lets a member authorize sending or manage credentials', () => {
    for (const permission of sendingAndSecrets) {
      expect(can('owner', permission)).toBe(true);
      expect(can('admin', permission)).toBe(true);
      expect(can('member', permission)).toBe(false);
    }
  });
  it('keeps ownership-sensitive actions for owners', () => {
    for (const permission of ownerOnly) {
      expect(ROLES.filter((role) => can(role, permission))).toEqual(['owner']);
    }
  });
  it('limits admins to managing ordinary members', () => {
    expect(ROLES.filter((role) => can('admin', ROLE_PERMISSION[role]))).toEqual(['member']);
    expect(ROLES.filter((role) => can('owner', ROLE_PERMISSION[role]))).toEqual([...ROLES]);
    expect(ROLES.filter((role) => can('member', ROLE_PERMISSION[role]))).toEqual([]);
  });
  it('shows member email addresses to owners and admins only', () => {
    expect(ROLES.filter((role) => can(role, 'members.emails.read'))).toEqual(['owner', 'admin']);
  });
  it('lets members manage leads, agents and drafts', () => {
    for (const permission of ['leads.manage', 'agents.configure', 'drafts.prepare'] as const) {
      expect(can('member', permission)).toBe(true);
    }
  });
  it('gives owners every permission', () => {
    for (const permission of Object.keys(PERMISSIONS) as Permission[]) expect(can('owner', permission)).toBe(true);
  });
});

describe('inputs and tokens', () => {
  it('rejects malformed or widened queue messages', () => {
    const id = '7f0c1f6e-2b3a-4c55-9a1e-0f6c2d7b8a90';
    expect(queueMessageSchema.safeParse({ jobId: id, workspaceId: id }).success).toBe(true);
    expect(queueMessageSchema.safeParse({ jobId: id }).success).toBe(false);
    expect(queueMessageSchema.safeParse({ jobId: id, workspaceId: 'x' }).success).toBe(false);
    expect(queueMessageSchema.safeParse({ jobId: id, workspaceId: id, extra: 1 }).success).toBe(false);
  });
  it('creates unguessable tokens and stores only a hash', () => {
    const token = newToken();
    expect(token).not.toBe(newToken());
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('normalizes e-mail addresses', () => {
    expect(normalizeEmail('  A@Example.TEST ')).toBe('a@example.test');
  });
  it('refuses a short auth secret', () => {
    expect(() => createAuth({} as PrismaClient, { secret: 'short', appUrl: 'http://localhost' })).toThrow();
  });
});
