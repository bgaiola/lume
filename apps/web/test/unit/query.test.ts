import { type AuthenticatedUser } from '@lume/protocol';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});

import { forgetBetweenPeople, queryClient } from '../../src/lib/query';
import { useAuthStore } from '../../src/stores/auth-store';

const ana: AuthenticatedUser = {
  id: 'cana00000000000000000000',
  email: 'ana@example.com',
  name: 'Ana',
  avatarUrl: null,
  organizationId: 'cnorte000000000000000000',
  role: 'ADMIN',
  createdAt: '2027-01-01T09:00:00.000Z',
};
const enter = (user: AuthenticatedUser) =>
  useAuthStore.getState().setSession({
    user,
    accessToken: 'token',
    accessTokenExpiresAt: '2027-01-01T17:00:00.000Z',
  });
const team = ['company', 'members'];

beforeAll(forgetBetweenPeople);
beforeEach(() => {
  enter(ana);
  queryClient.setQueryData(team, { members: ['Ana', 'Luis'] });
});

it.each([
  ['another person', { id: 'cluis0000000000000000000' }],
  ['another company', { organizationId: 'csur00000000000000000000' }],
  ['no company', { organizationId: null, role: null }],
  ['another role', { role: 'TECHNICIAN' as const }],
])('keeps nothing for %s', (_who, change) => {
  enter({ ...ana, ...change });
  expect(queryClient.getQueryData(team)).toBeUndefined();
});

it('keeps nothing when they leave', () => {
  useAuthStore.getState().clear();
  expect(queryClient.getQueryData(team)).toBeUndefined();
});

it('keeps it when the same person goes on', () => {
  enter({ ...ana, name: 'Ana María' });
  expect(queryClient.getQueryData(team)).toBeDefined();
});
