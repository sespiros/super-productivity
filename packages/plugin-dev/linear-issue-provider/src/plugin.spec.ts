import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
} from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;

beforeAll(async () => {
  vi.stubGlobal('PluginAPI', {
    registerIssueProvider: (provider: IssueProviderPluginDefinition) => {
      definition = provider;
    },
    translate: (key: string) => key,
  });
  await import('./plugin');
});

afterAll(() => vi.unstubAllGlobals());

const makeIssue = (title = 'Some title') => ({
  id: 'linear-issue-id',
  identifier: 'PLAT-123',
  number: 123,
  title,
  url: 'https://linear.app/team/issue/PLAT-123',
  state: { name: 'In Progress', type: 'started' },
  updatedAt: '2026-01-01T12:00:00Z',
  createdAt: '2026-01-01T10:00:00Z',
  priority: 0,
});

const makeHttp = (issue: ReturnType<typeof makeIssue>): PluginHttp =>
  ({
    post: vi.fn(async () => ({
      data: {
        issue,
        viewer: { assignedIssues: { nodes: [issue] } },
      },
    })),
  }) as unknown as PluginHttp;

describe('Linear issue titles', () => {
  it('keeps the imported identifier when fetching the full issue', async () => {
    const issue = makeIssue();
    const http = makeHttp(issue);
    const searchResults = await definition.searchIssues('PLAT-123', {}, http);
    const backlogIssues = await definition.getNewIssuesForBacklog!({}, http);
    const refreshed = await definition.getById(issue.id, {}, http);

    expect(searchResults[0].title).toBe('PLAT-123 Some title');
    expect(backlogIssues[0].title).toBe(searchResults[0].title);
    expect(refreshed.title).toBe(searchResults[0].title);
  });

  it('keeps the identifier in the sync values after a remote rename', async () => {
    const issue = makeIssue();
    const http = makeHttp(issue);
    const previous = await definition.getById(issue.id, {}, http);
    issue.title = 'Renamed title';
    const refreshed = await definition.getById(issue.id, {}, http);

    expect(refreshed.title).toBe('PLAT-123 Renamed title');
    expect(refreshed.title).not.toBe(previous.title);
    expect(definition.extractSyncValues!(refreshed).title).toBe(refreshed.title);
  });

  it('does not accumulate identifiers on repeated refreshes', async () => {
    const issue = makeIssue();
    const http = makeHttp(issue);
    const first = await definition.getById(issue.id, {}, http);
    const second = await definition.getById(issue.id, {}, http);

    expect(first.title).toBe('PLAT-123 Some title');
    expect(second.title).toBe(first.title);
    expect(issue.title).toBe('Some title');
  });
});

describe('Linear backlog auto-import', () => {
  const stateTypesSent = async (config: Record<string, unknown>) => {
    const http = makeHttp(makeIssue());
    await definition.getNewIssuesForBacklog!(config, http);
    const [, body] = vi.mocked(http.post).mock.calls[0] as unknown as [
      string,
      { variables: { stateTypes: string[] } },
    ];
    return body.variables.stateTypes;
  };

  it('imports backlog issues by default', async () => {
    expect(await stateTypesSent({})).toEqual(['backlog', 'unstarted', 'started']);
  });

  it('skips backlog issues when the option is on', async () => {
    expect(await stateTypesSent({ skipBacklogOnAutoImport: true })).toEqual([
      'unstarted',
      'started',
    ]);
  });

  it('still lists backlog issues in manual search when the option is on', async () => {
    const http = makeHttp(makeIssue());
    await definition.searchIssues('', { skipBacklogOnAutoImport: true }, http);
    const [, body] = vi.mocked(http.post).mock.calls[0] as unknown as [
      string,
      { variables: { stateTypes: string[] } },
    ];
    expect(body.variables.stateTypes).toContain('backlog');
  });
});

describe('Linear sub-issues', () => {
  it('passes the parent issue id on to the import', async () => {
    const child = { ...makeIssue(), parent: { id: 'parent-issue-id' } };
    const http = makeHttp(child);
    const [result] = await definition.getNewIssuesForBacklog!({}, http);

    expect(result.parentId).toBe('parent-issue-id');
  });

  it('gives a top-level issue no parent id', async () => {
    const http = makeHttp({ ...makeIssue(), parent: null } as ReturnType<
      typeof makeIssue
    >);
    const [result] = await definition.searchIssues('', {}, http);

    expect(result.parentId).toBeUndefined();
  });
});

describe('Linear team and project pickers', () => {
  const loadOptionsOf = (key: string) => {
    const field = definition.configFields.find((f) => f.key === key);
    return field!.loadOptions!;
  };
  const listHttp = (data: unknown): PluginHttp =>
    ({ post: vi.fn(async () => ({ data })) }) as unknown as PluginHttp;

  it('lists teams by name and key, sorted, after the empty "all" option', async () => {
    const http = listHttp({
      teams: {
        nodes: [
          { id: 't2', name: 'Platform', key: 'PLAT' },
          { id: 't1', name: 'Design', key: 'DES' },
        ],
      },
    });

    expect(await loadOptionsOf('teamId')({}, http)).toEqual([
      { label: 'CFG.ALL_TEAMS', value: '' },
      { label: 'Design (DES)', value: 't1' },
      { label: 'Platform (PLAT)', value: 't2' },
    ]);
  });

  it('lists projects by name, sorted, after the empty "all" option', async () => {
    const http = listHttp({
      projects: {
        nodes: [
          { id: 'p2', name: 'Website' },
          { id: 'p1', name: 'Mobile app' },
        ],
      },
    });

    expect(await loadOptionsOf('projectId')({}, http)).toEqual([
      { label: 'CFG.ALL_PROJECTS', value: '' },
      { label: 'Mobile app', value: 'p1' },
      { label: 'Website', value: 'p2' },
    ]);
  });
});
