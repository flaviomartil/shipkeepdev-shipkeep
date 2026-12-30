import { TestBed } from '@angular/core/testing';

import { AccessApi } from '../access/access-api';
import { DeliveryApi } from '../delivery/delivery-api';
import { FleetApi } from '../fleet/fleet-api';
import { IdentityRequestError } from '../identity/identity-api';
import { WorkspaceApi } from '../workspace/workspace-api';

import { PaletteIndex } from './palette-index';

const ORG = 'org-1';

describe('palette index (#271)', () => {
  function setup(overrides: {
    members?: (organizationId: string, cursor?: string) => Promise<unknown>;
    nodes?: () => Promise<unknown>;
  }) {
    const forbidden = () => Promise.reject(new IdentityRequestError(404));
    const workspace = {
      projects: vi.fn(() =>
        Promise.resolve([
          { id: 'p1', name: 'Demo' },
          { id: 'p2', name: 'Hidden' },
        ]),
      ),
      environments: vi.fn((_org: string, project: string) =>
        project === 'p1' ? Promise.resolve([{ id: 'e1', name: 'production' }]) : forbidden(),
      ),
    };
    const delivery = {
      applications: vi.fn(() => Promise.resolve([{ id: 'a1', name: 'storefront' }])),
    };
    const fleet = {
      nodes: vi.fn(
        overrides.nodes ??
          (() =>
            Promise.resolve([
              { id: 'n1', name: 'node16', status: 'ready' },
              { id: 'n2', name: 'old', status: 'removed' },
            ])),
      ),
    };
    const access = {
      members: vi.fn(
        overrides.members ??
          (() => Promise.resolve({ items: [{ email: 'ada@example.com' }], nextCursor: null })),
      ),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceApi, useValue: workspace },
        { provide: DeliveryApi, useValue: delivery },
        { provide: FleetApi, useValue: fleet },
        { provide: AccessApi, useValue: access },
      ],
    });
    return TestBed.inject(PaletteIndex);
  }

  it('finds environments, applications, servers and members, with where they live', async () => {
    const entries = await setup({}).load(ORG);
    expect(entries.map((e) => [e.label, e.detail ?? null, e.link.join('/')])).toEqual([
      ['production', 'Demo', '/orgs/org-1/projects/p1/environments/e1'],
      [
        'storefront',
        'Demo · production',
        '/orgs/org-1/projects/p1/environments/e1/applications/a1',
      ],
      ['node16', null, '/orgs/org-1/servers/n1'],
      ['ada@example.com', null, '/orgs/org-1/members'],
    ]);
    expect(entries.every((e) => e.raw)).toBe(true);
  });

  it('leaves out every list the account may not read', async () => {
    const forbidden = () => Promise.reject(new IdentityRequestError(403));
    const entries = await setup({ members: forbidden, nodes: forbidden }).load(ORG);
    expect(entries.map((e) => e.label)).toEqual(['production', 'storefront']);
  });

  it('stops paginating members when a cursor repeats immediately, keeping other entries', async () => {
    const calls: Array<string | undefined> = [];
    const index = setup({
      members: (_org, cursor) => {
        calls.push(cursor);
        return Promise.resolve(
          cursor === undefined
            ? { items: [{ email: 'ada@example.com' }], nextCursor: 'A' }
            : { items: [{ email: 'grace@example.com' }], nextCursor: 'A' },
        );
      },
    });

    const entries = await index.load(ORG);
    expect(calls).toEqual([undefined, 'A']);
    expect(entries.map((e) => e.label)).toEqual([
      'production',
      'storefront',
      'node16',
      'ada@example.com',
      'grace@example.com',
    ]);
  });

  it('stops on a longer cursor cycle A -> B -> A and starts fresh on the next load', async () => {
    const calls: Array<string | undefined> = [];
    const index = setup({
      members: (_org, cursor) => {
        calls.push(cursor);
        if (cursor === undefined) {
          return Promise.resolve({ items: [{ email: 'one@example.com' }], nextCursor: 'A' });
        }
        if (cursor === 'A') {
          return Promise.resolve({ items: [{ email: 'two@example.com' }], nextCursor: 'B' });
        }
        return Promise.resolve({ items: [{ email: 'three@example.com' }], nextCursor: 'A' });
      },
    });

    const first = await index.load(ORG);
    expect(calls).toEqual([undefined, 'A', 'B']);
    expect(first.map((e) => e.label)).toEqual([
      'production',
      'storefront',
      'node16',
      'one@example.com',
      'two@example.com',
      'three@example.com',
    ]);

    calls.length = 0;
    const second = await index.load(ORG);
    expect(calls).toEqual([undefined, 'A', 'B']);
    expect(second.map((e) => e.label)).toEqual(first.map((e) => e.label));
  });

  it('reads until nextCursor is null and enforces the five-page cap on fresh cursors', async () => {
    const normalCalls: Array<string | undefined> = [];
    const normalEntries = await setup({
      members: (_org, cursor) => {
        normalCalls.push(cursor);
        return Promise.resolve(
          cursor === undefined
            ? { items: [{ email: 'first@example.com' }], nextCursor: 'p2' }
            : { items: [{ email: 'second@example.com' }], nextCursor: null },
        );
      },
    }).load(ORG);
    expect(normalCalls).toEqual([undefined, 'p2']);
    expect(normalEntries.map((e) => e.label)).toEqual([
      'production',
      'storefront',
      'node16',
      'first@example.com',
      'second@example.com',
    ]);

    TestBed.resetTestingModule();

    const cappedCalls: Array<string | undefined> = [];
    const cappedEntries = await setup({
      members: (_org, cursor) => {
        const page = cappedCalls.length;
        cappedCalls.push(cursor);
        return Promise.resolve({
          items: [{ email: `member-${String(page)}@example.com` }],
          nextCursor: `c${String(page + 1)}`,
        });
      },
    }).load(ORG);
    expect(cappedCalls).toEqual([undefined, 'c1', 'c2', 'c3', 'c4']);
    expect(cappedEntries.map((e) => e.label)).toEqual([
      'production',
      'storefront',
      'node16',
      'member-0@example.com',
      'member-1@example.com',
      'member-2@example.com',
      'member-3@example.com',
      'member-4@example.com',
    ]);
  });
});
