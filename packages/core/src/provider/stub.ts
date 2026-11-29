// A provider for tests: canned JSON, no program. Chosen only in code
// (openYamori({ providers: { stub } }) or createRegistry({ providers })); no
// environment variable switches to it, so a repo can't inject one.
import type { ProviderId } from '../host/types.ts';
import type { Provider, StructuredRequest, StructuredResult } from './types.ts';

export interface StubProvider extends Provider {
  readonly requests: StructuredRequest[];
}

export function createStubProvider(
  reply: (req: StructuredRequest) => unknown = () => ({}),
  { id = 'claude' as ProviderId, loggedIn = true } = {},
): StubProvider {
  const requests: StructuredRequest[] = [];
  return {
    id,
    displayName: 'Stub',
    requests,
    async status() {
      return { found: true, path: '/stub/' + id, pathSource: 'path', loggedIn };
    },
    async models() {
      return [{ id: 'stub', label: 'Stub' }];
    },
    async requestStructured(req): Promise<StructuredResult> {
      requests.push(req);
      const value = reply(req);
      return { raw: typeof value === 'string' ? value : JSON.stringify(value), actualModel: 'stub' };
    },
  };
}
