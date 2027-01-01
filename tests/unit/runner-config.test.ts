/** ADR-036 section 3.1: configuration cannot change how a job is confined, and a differing container is refused. */
import { describe, expect, it } from 'vitest';
import { differences, networkDifferences, parseConfig, type JobSpec } from '@osp/local-agent-runner';

const image = `sha256:${'a'.repeat(64)}`;
const custom = { image, args: [], env: [], allowedHosts: [], cliVersion: '1', capabilities: { structuredOutput: true, toolFree: true, reportsUsage: true, cancellation: true, dataDestination: 'remote', authentication: 'none' } };
const config = { apiUrl: 'https://osp.example.test', name: 'Bench', tokenFile: '/tmp/token', adapters: { custom } };

describe('runner configuration', () => {
  it('accepts the listed keys only', () => {
    expect(() => parseConfig(config)).not.toThrow();
    for (const extra of [{ mounts: ['/:/host'] }, { privileged: true }, { network: 'host' }, { user: 'root' }, { capAdd: ['ALL'] }]) {
      expect(() => parseConfig({ ...config, adapters: { custom: { ...custom, ...extra } } }), JSON.stringify(extra)).toThrow();
      expect(() => parseConfig({ ...config, ...extra }), JSON.stringify(extra)).toThrow();
    }
  });

  it('takes the two vendor adapters, but no extra argument or session token for them', () => {
    const own = { ...custom, env: ['ANTHROPIC_API_KEY'] };
    expect(() => parseConfig({ ...config, adapters: { claude_code: own, codex: { ...custom, env: ['CODEX_API_KEY'] } } })).not.toThrow();
    for (const name of ['claude_code', 'codex'] as const) {
      for (const bad of [{ args: ['--dangerously-skip-permissions'] }, { env: ['CLAUDE_CODE_OAUTH_TOKEN'] }, { env: ['CODEX_ACCESS_TOKEN'] }]) {
        expect(() => parseConfig({ ...config, adapters: { [name]: { ...custom, ...bad } } }), `${name} ${JSON.stringify(bad)}`).toThrow();
      }
    }
    expect(() => parseConfig({ ...config, adapters: {} })).toThrow(/At least one/);
    expect(() => parseConfig({ ...config, adapters: { grok: custom } })).toThrow();
  });

  it('refuses a named image and plain HTTP away from loopback', () => {
    expect(() => parseConfig({ ...config, adapters: { custom: { ...custom, image: 'fake:latest' } } })).toThrow();
    expect(() => parseConfig({ ...config, apiUrl: 'http://osp.example.test' })).toThrow(/https/);
    expect(() => parseConfig({ ...config, apiUrl: 'http://127.0.0.1:3000' })).not.toThrow();
  });
});

describe('allowed hosts', () => {
  const proxyImage = `sha256:${'b'.repeat(64)}`;
  const withHosts = (allowedHosts: string[], over: object = { proxyImage }) => () => parseConfig({ ...config, ...over, adapters: { custom: { ...custom, allowedHosts } } });

  it('need a proxy image, a name and a port, and declare that data leaves this computer', () => {
    expect(withHosts(['api.example.test:443'])).not.toThrow();
    expect(withHosts(['api.example.test:443'], {})).toThrow(/proxyImage/);
    for (const host of ['api.example.test', '10.0.0.1:443', 'localhost:443', '*.example.test:443', 'http://api.example.test:443', 'api.example.test:443/path']) {
      expect(withHosts([host]), host).toThrow();
    }
    const local = { ...custom, allowedHosts: ['api.example.test:443'], capabilities: { ...custom.capabilities, dataDestination: 'local' } };
    expect(() => parseConfig({ ...config, proxyImage, adapters: { custom: local } })).toThrow(/dataDestination/);
  });

  it('use a network with no route out and no host address, or none at all', () => {
    const good = { Internal: true, Driver: 'bridge', EnableIPv6: false, Options: { 'com.docker.network.bridge.inhibit_ipv4': 'true' } };
    expect(networkDifferences(good)).toEqual([]);
    expect(networkDifferences({ ...good, Internal: false })).toEqual(['Internal']);
    expect(networkDifferences({ ...good, Options: {} })).toEqual(['inhibit_ipv4']);
    expect(networkDifferences({ ...good, Driver: 'host' })).toEqual(['Driver']);
    expect(networkDifferences({ ...good, EnableIPv6: true })).toEqual(['EnableIPv6']);
  });
});

describe('the container check', () => {
  const spec: JobSpec = { image, args: [], env: {} };
  const good = () => ({
    Config: { User: '65534:65534', Image: image, Env: ['HOME=/home/job', 'PATH=/bin'] },
    Mounts: [],
    HostConfig: {
      NetworkMode: 'none', ReadonlyRootfs: true, Privileged: false, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], IpcMode: 'private',
      Memory: 536_870_912, PidsLimit: 128, NanoCpus: 1_000_000_000,
      Tmpfs: { '/work': 'rw,noexec,nosuid,nodev,size=67108864,mode=1777', '/home/job': 'rw,noexec,nosuid,nodev,size=67108864,mode=1777' },
    } as Record<string, unknown>,
  });

  it('accepts the specification and names each difference from it', () => {
    expect(differences(spec, good(), ['PATH=/bin'])).toEqual([]);
    const changes: Array<[string, unknown]> = [
      ['NetworkMode', 'bridge'], ['ReadonlyRootfs', false], ['Privileged', true], ['CapDrop', []], ['CapAdd', ['SYS_ADMIN']], ['SecurityOpt', ['seccomp=unconfined']],
      ['Binds', ['/var/run/docker.sock:/var/run/docker.sock']], ['Devices', [{ PathOnHost: '/dev/sda' }]], ['PidMode', 'host'], ['IpcMode', 'host'], ['UsernsMode', 'host'],
      ['Memory', 0], ['PidsLimit', null], ['Tmpfs', { '/work': 'rw,exec' }], ['VolumesFrom', ['other']], ['ExtraHosts', ['a:1.2.3.4']],
    ];
    for (const [name, value] of changes) {
      const container = good();
      container.HostConfig[name] = value;
      expect(differences(spec, container, ['PATH=/bin']), name).toContain(name);
    }
    const rooted = good();
    rooted.Config.User = 'root';
    rooted.Config.Env.push('TOKEN=x');
    expect(differences(spec, rooted, ['PATH=/bin'])).toEqual(['User', 'Env']);
    expect(differences(spec, { ...good(), Mounts: [{ Type: 'volume' }] }, ['PATH=/bin'])).toEqual(['container mounts']);
  });
});
