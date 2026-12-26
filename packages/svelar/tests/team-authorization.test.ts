import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as kit from '@sveltejs/kit';
import { superValidate } from 'sveltekit-superforms/server';
import { valibot, zod4 } from 'sveltekit-superforms/adapters';
import ts from 'typescript';
import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as actions from '../src/actions/index.js';
import * as authentication from '../src/auth/index.js';
import { NewCommandTemplates as T, type ValidationProvider } from '../src/cli/commands/NewCommandTemplates.js';
import { Connection } from '../src/database/Connection.js';
import { svelarCoreMigrations } from '../src/database/CoreMigrations.js';
import { Migrator } from '../src/database/Migration.js';
import * as errors from '../src/errors/index.js';
import * as forms from '../src/forms/index.js';
import { Teams } from '../src/teams/index.js';

// Runs the generated page, requests, DTOs and actions against the real Teams service.
function loadPage(provider: ValidationProvider): any {
  const modules: Record<string, unknown> = {
    '@sveltejs/kit': kit, 'sveltekit-superforms': { superValidate }, 'sveltekit-superforms/adapters': { zod4, valibot }, valibot: v,
    '@beeblock/svelar/validation': { z }, '@beeblock/svelar/teams': { Teams }, '@beeblock/svelar/actions': actions,
    '@beeblock/svelar/auth': authentication, '@beeblock/svelar/errors': errors, '@beeblock/svelar/forms': forms,
  };
  const evaluate = (source: string): any => {
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const module = { exports: {} };
    new Function('exports', 'require', 'module', outputText)(module.exports, (id: string) => {
      const name = id in modules ? id : id.split('/').pop()!;
      if (!(name in modules)) throw new Error('Unbound import: ' + id);
      return modules[name];
    }, module);
    return module.exports;
  };
  modules['team.schema.js'] = evaluate(T.teamSchema(provider));
  modules['TeamDtos.js'] = evaluate(T.teamDtos());
  modules['TeamRequests.js'] = evaluate(T.teamRequests());
  modules['TeamActions.js'] = evaluate(T.teamActions());
  return evaluate(T.applyValidationProvider(T.teamPageServer(), provider));
}

describe.each<ValidationProvider>(['zod', 'valibot'])('generated team page authorization (%s)', (provider) => {
  let root: string;
  let page: any;
  let team: { id: string };
  let foreign: { id: string };
  let invitation: string;
  let userIds: Record<number, string>;
  const OWNER = 1, ADMIN = 2, MEMBER = 3, OUTSIDER = 4;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'svelar-team-auth-'));
    await Connection.disconnect();
    Connection.configure({ default: 'sqlite', connections: { sqlite: { driver: 'sqlite', filename: join(root, 'db.sqlite') } } });
    await new Migrator().fresh(svelarCoreMigrations());
    Teams.configure({ driver: 'database' });
    team = await Teams.create({ name: 'Alpha', ownerId: OWNER }) as any;
    foreign = await Teams.create({ name: 'Beta', ownerId: OUTSIDER }) as any;
    await Teams.addMember(team.id, ADMIN, 'admin');
    await Teams.addMember(team.id, MEMBER, 'member');
    invitation = (await Teams.invite(team.id, 'guest@example.test')).id;
    // The page submits the stored ID; SQLite keeps numeric IDs as '3.0' in this text column.
    userIds = Object.fromEntries((await Teams.getMembers(team.id)).map((member) => [Number(member.userId), String(member.userId)]));
    page = loadPage(provider);
  });
  afterEach(async () => {
    Teams.configure({ driver: 'memory' });
    await Connection.disconnect();
    await rm(root, { recursive: true, force: true });
  });

  const submit = (action: string, userId: number | null, fields: Record<string, string>) => {
    const url = 'https://app.example/dashboard/team?/' + action;
    return page.actions[action]({
      locals: { user: userId === null ? null : { id: userId } }, url: new URL(url),
      request: new Request(url, { method: 'POST', body: new URLSearchParams(fields) }),
    });
  };
  const roleOf = async (userId: number) => (await Teams.getMembers(team.id)).find((member) => Number(member.userId) === userId)?.role;
  const attempts = (): Array<[string, Record<string, string>]> => [
    ['updateRole', { teamId: team.id, userId: userIds[MEMBER], role: 'admin' }],
    ['updateTeam', { teamId: team.id, name: 'Hijacked' }],
    ['removeMember', { teamId: team.id, userId: userIds[ADMIN] }],
    ['invite', { teamId: team.id, email: 'evil@example.test', role: 'admin' }],
    ['cancelInvitation', { invitationId: invitation }],
  ];

  it.each([['member', MEMBER], ['owner of another team', OUTSIDER], ['signed-out visitor', null]])('denies every action to a %s', async (_label, userId) => {
    for (const [action, fields] of attempts()) expect((await submit(action, userId as number | null, fields)).status, action).toBe(403);
    expect(await roleOf(MEMBER)).toBe('member');
    expect(await roleOf(ADMIN)).toBe('admin');
    expect((await Teams.findById(team.id))?.name).toBe('Alpha');
    expect((await Teams.getPendingInvitations(team.id)).map((item) => item.id)).toEqual([invitation]);
  });

  it('checks the validated team, not another copy of the field in the same form', async () => {
    const url = 'https://app.example/dashboard/team?/updateTeam';
    const body = new URLSearchParams([['teamId', foreign.id], ['teamId', team.id], ['name', 'Hijacked']]);
    await page.actions.updateTeam({ locals: { user: { id: OUTSIDER } }, url: new URL(url), request: new Request(url, { method: 'POST', body }) });
    expect((await Teams.findById(team.id))?.name).toBe('Alpha');
  });

  it.each([['owner', OWNER], ['admin', ADMIN]])('lets the team %s manage it', async (_label, userId) => {
    expect(await submit('updateTeam', userId as number, { teamId: team.id, name: 'Renamed' })).toMatchObject({ success: true });
    expect(await submit('updateRole', userId as number, { teamId: team.id, userId: userIds[MEMBER], role: 'admin' })).toMatchObject({ success: true });
    expect(await submit('cancelInvitation', userId as number, { invitationId: invitation })).toMatchObject({ success: true });
    expect(await roleOf(MEMBER)).toBe('admin');
  });

  it('hides invitations and management controls from members', async () => {
    const load = (id: number) => page.load({ locals: { user: { id, name: 'User', email: 'u@example.test' } } });
    expect(await load(MEMBER)).toMatchObject({ canManage: false, invitations: [] });
    expect(await load(ADMIN)).toMatchObject({ canManage: true, invitations: [{ id: invitation }] });
    await expect(page.load({ locals: { user: null } })).rejects.toMatchObject({ status: 302, location: '/login' });
  });
});
