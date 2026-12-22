import { EventEmitter } from 'events';
import {
  HandoffTunnelService,
  resolveCloudflaredDownloadInfo,
} from './handoff-tunnel.service';

class TestableHandoffTunnelService extends HandoffTunnelService {
  mockChild: MockChildProcess | null = null;

  protected override spawnProcess(): any {
    if (!this.mockChild) {
      throw new Error('mockChild not configured');
    }
    return this.mockChild;
  }

  protected override hasBinaryInPath(): boolean {
    return true;
  }
}

class MockChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = jest.fn((signal?: NodeJS.Signals) => {
    this.signalCode = signal || 'SIGTERM';
    this.exitCode = 0;
    queueMicrotask(() => this.emit('exit', 0, this.signalCode));
    return true;
  });
}

describe('HandoffTunnelService', () => {
  const originalTunnelEnv = process.env.HANDOFF_TUNNEL;

  afterEach(() => {
    if (originalTunnelEnv === undefined) delete process.env.HANDOFF_TUNNEL;
    else process.env.HANDOFF_TUNNEL = originalTunnelEnv;
  });

  it('evaluates isEnabled() across HANDOFF_TUNNEL modes', () => {
    const service = new HandoffTunnelService();

    delete process.env.HANDOFF_TUNNEL;
    expect(service.isEnabled()).toBe(true);

    for (const enabled of ['auto', 'cloudflared', 'true', '1']) {
      process.env.HANDOFF_TUNNEL = enabled;
      expect(service.isEnabled()).toBe(true);
    }

    for (const disabled of ['off', 'false', '0', 'none', 'disabled']) {
      process.env.HANDOFF_TUNNEL = disabled;
      expect(service.isEnabled()).toBe(false);
    }
  });

  it('resolves cloudflared download URLs for supported platforms and returns null otherwise', () => {
    expect(resolveCloudflaredDownloadInfo('linux', 'x64')).toEqual({
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64',
      fileName: 'cloudflared',
      isTgz: false,
    });
    expect(resolveCloudflaredDownloadInfo('linux', 'arm64')).toEqual({
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64',
      fileName: 'cloudflared',
      isTgz: false,
    });
    expect(resolveCloudflaredDownloadInfo('darwin', 'arm64')).toEqual({
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz',
      fileName: 'cloudflared',
      isTgz: true,
    });
    expect(resolveCloudflaredDownloadInfo('win32', 'x64')).toEqual({
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
      fileName: 'cloudflared.exe',
      isTgz: false,
    });
    expect(resolveCloudflaredDownloadInfo('freebsd', 'x64')).toBeNull();
  });

  it('returns publicUrl when cloudflared emits a trycloudflare URL and terminates cleanly on close()', async () => {
    const service = new TestableHandoffTunnelService();
    const child = new MockChildProcess();
    service.mockChild = child;

    const handlePromise = service.openTunnel('http://127.0.0.1:45678', 5000);
    setTimeout(() => {
      child.stderr.emit(
        'data',
        Buffer.from(
          '2026-12-21T10:00:00Z INF |  https://cool-lion-42.trycloudflare.com  |\n',
        ),
      );
    }, 10);

    const handle = await handlePromise;
    expect(handle).not.toBeNull();
    expect(handle?.publicUrl).toBe('https://cool-lion-42.trycloudflare.com');

    await handle?.close();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('returns null cleanly when cloudflared exits before emitting a URL', async () => {
    const service = new TestableHandoffTunnelService();
    const child = new MockChildProcess();
    service.mockChild = child;

    const handlePromise = service.openTunnel('http://127.0.0.1:45678', 5000);
    setTimeout(() => {
      child.stderr.emit('data', Buffer.from('network unreachable\n'));
      child.exitCode = 1;
      child.emit('exit', 1, null);
    }, 10);

    const handle = await handlePromise;
    expect(handle).toBeNull();
  });
});
