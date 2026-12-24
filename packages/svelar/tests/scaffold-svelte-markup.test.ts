import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { NewCommandTemplates as T } from '../src/cli/commands/NewCommandTemplates.js';
import { transformScaffoldFile } from '../src/cli/commands/NewCommand.js';

const pages: [string, () => string, Record<string, string>][] = [
  ['login', T.loginPageSvelte, { default: 'enhance' }],
  ['register', T.registerPageSvelte, { default: 'enhance' }],
  ['forgot-password', T.forgotPasswordPageSvelte, { default: 'enhance' }],
  ['reset-password', T.resetPasswordPageSvelte, { default: 'enhance' }],
  ['otp-login', T.otpLoginPageSvelte, { send: 'requestEnhance', verify: 'verifyEnhance' }],
  ['invitations/[token]', T.invitationPageSvelte, { accept: 'enhance' }],
  ['dashboard/api-keys', T.apiKeysPageSvelte, { create: 'enhanceCreateKey', revoke: 'enhanceRevoke' }],
  ['dashboard/team', T.teamPageSvelte, {
    updateTeam: 'enhanceUpdateTeam', invite: 'enhanceInvite', removeMember: 'enhance', cancelInvitation: 'enhance',
  }],
];

describe.each(['zod', 'valibot'] as const)('generated Svelte markup (%s)', (provider) => {
  it.each(pages)('preserves native POST and attaches the matching handler for %s', (route, template, handlers) => {
    const path = 'src/routes/' + route + '/+page.svelte';
    const source = T.applyValidationProvider(template(), provider, path);
    for (const flat of [false, true]) {
      const file = transformScaffoldFile(path, source, flat);
      expect(file.content).toContain("import { fromAction } from 'svelte/attachments'");
      for (const [action, handler] of Object.entries(handlers)) {
        const target = action === 'default' ? '' : ' action="?/' + action + '"';
        expect(file.content).toContain('<form method="POST"' + target + ' {@attach fromAction(' + handler + ')}');
      }
      for (const generate of ['client', 'server'] as const) {
        expect(compile(file.content, { filename: file.path, generate }).warnings).toEqual([]);
      }
    }
  });
});

it.each(['client', 'server'] as const)('compiles branding and dashboard navigation without warnings (%s)', (generate) => {
  expect(compile(T.authFrame(), { filename: 'AuthFrame.svelte', generate }).warnings).toEqual([]);
  expect(compile(T.dashboardLayoutSvelte(), { filename: '+layout.svelte', generate }).warnings).toEqual([]);
});
