import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import * as http from 'http';
import * as os from 'os';
import { HandoffTunnelHandle } from '../../interfaces/browser/handoff-tunnel.interface';
import { HandoffTunnelService } from './handoff-tunnel.service';

export interface HandoffPageLike {
  screenshot: () => Promise<Uint8Array>;
  click: (x: number, y: number) => Promise<void>;
  scroll: (
    x: number,
    y: number,
    deltaX: number,
    deltaY: number,
  ) => Promise<void>;
  type: (text: string) => Promise<void>;
  keyPress: (key: string) => Promise<void>;
  url: () => Promise<string>;
}

export type HandoffPageSource =
  | HandoffPageLike
  | (() => Promise<HandoffPageLike> | HandoffPageLike);

interface ActiveHandoff {
  id: string;
  token: string;
  getPage: () => Promise<HandoffPageLike>;
  reason: string;
  server?: http.Server;
  tunnel?: HandoffTunnelHandle;
  timer: NodeJS.Timeout;
  released: boolean;
  opChain: Promise<unknown>;
  inFlight: boolean;
  lastFrame?: Buffer;
}

const HANDOFF_TTL_MS = 10 * 60 * 1000;
const STALE_CDP_SESSION_RE =
  /Session with given id not found|-32001|Target closed|Execution context was destroyed|Cannot find context/i;

function resolveLanIpv4(): string | null {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return null;
}

@Injectable()
export class BrowserHandoffService implements OnModuleDestroy {
  private readonly logger = new Logger(BrowserHandoffService.name);
  private readonly handoffs = new Map<string, ActiveHandoff>();
  private readonly tokenToId = new Map<string, string>();
  private integratedPort?: number;

  constructor(
    @Optional() private readonly tunnelService?: HandoffTunnelService,
  ) {}

  /**
   * Registers the main NestJS HTTP port so handoffs are served under `/handoff/:token`
   * on a fixed port (works with LAN access and tunnels like Cloudflare Tunnel).
   */
  setIntegratedHttpBase(port: number): void {
    this.integratedPort = port;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.handoffs.keys()).map((id) => this.releaseHandoff(id)),
    );
  }

  async createHandoff(
    pageSource: HandoffPageSource,
    reason: string,
  ): Promise<{ handoffId: string; handoffUrl: string }> {
    const getPage =
      typeof pageSource === 'function'
        ? () => Promise.resolve(pageSource())
        : () => Promise.resolve(pageSource);

    const id = crypto.randomBytes(6).toString('hex');
    const token = crypto.randomBytes(16).toString('hex');
    const publicBase = (process.env.HANDOFF_PUBLIC_URL || '')
      .trim()
      .replace(/\/+$/, '');

    let server: http.Server | undefined;
    let tunnel: HandoffTunnelHandle | undefined;
    let handoffUrl: string;

    if (publicBase) {
      if (this.integratedPort) {
        handoffUrl = `${publicBase}/handoff/${token}`;
      } else {
        const bindHost =
          (process.env.HANDOFF_BIND_HOST || '').trim() || '127.0.0.1';
        const ephemeral = await this.startEphemeralServer(id, bindHost);
        server = ephemeral.server;
        handoffUrl = `${publicBase}/handoff/${token}`;
      }
    } else if (this.tunnelService?.isEnabled()) {
      const ephemeral = await this.startEphemeralServer(id, '127.0.0.1');
      const opened = await this.tunnelService.openTunnel(
        `http://127.0.0.1:${ephemeral.port}`,
      );
      if (opened) {
        server = ephemeral.server;
        tunnel = opened;
        handoffUrl = `${opened.publicUrl.replace(/\/+$/, '')}/handoff/${token}`;
      } else if (this.integratedPort) {
        await this.closeServer(ephemeral.server);
        handoffUrl = `http://${resolveLanIpv4() || '127.0.0.1'}:${this.integratedPort}/handoff/${token}`;
      } else {
        server = ephemeral.server;
        handoffUrl = `http://127.0.0.1:${ephemeral.port}/handoff/${token}`;
      }
    } else if (this.integratedPort) {
      handoffUrl = `http://${resolveLanIpv4() || '127.0.0.1'}:${this.integratedPort}/handoff/${token}`;
    } else {
      const bindHost =
        (process.env.HANDOFF_BIND_HOST || '').trim() || '127.0.0.1';
      const ephemeral = await this.startEphemeralServer(id, bindHost);
      server = ephemeral.server;
      handoffUrl = `http://127.0.0.1:${ephemeral.port}/handoff/${token}`;
    }

    const timer = setTimeout(() => {
      void this.releaseHandoff(id);
    }, HANDOFF_TTL_MS);
    timer.unref();

    this.handoffs.set(id, {
      id,
      token,
      getPage,
      reason,
      server,
      tunnel,
      timer,
      released: false,
      opChain: Promise.resolve(),
      inFlight: false,
    });
    this.tokenToId.set(token, id);

    this.logger.log(`🔐 Browser Handoff ativo (${id}): ${handoffUrl}`);
    return { handoffId: id, handoffUrl };
  }

  isReleased(handoffId: string): boolean {
    const h = this.handoffs.get(handoffId);
    return !h || h.released;
  }

  async releaseHandoff(handoffId: string): Promise<boolean> {
    const h = this.handoffs.get(handoffId);
    if (!h) return false;
    h.released = true;
    clearTimeout(h.timer);
    this.handoffs.delete(handoffId);
    this.tokenToId.delete(h.token);
    if (h.server) {
      await this.closeServer(h.server);
    }
    if (h.tunnel) {
      await h.tunnel.close().catch(() => undefined);
    }
    return true;
  }

  private async startEphemeralServer(
    id: string,
    bindHost: string,
  ): Promise<{ server: http.Server; port: number }> {
    const server = http.createServer((req, res) => {
      void this.handleRequest(id, req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, bindHost, () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { server, port };
  }

  private async closeServer(server: http.Server): Promise<void> {
    server.closeIdleConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Entrypoint for NestJS `HandoffController` (`/handoff/:token/*`). */
  async handleHttpRequestByToken(
    token: string,
    subPath: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedBody?: Record<string, any>,
  ): Promise<void> {
    const handoffId = this.tokenToId.get(token);
    if (!handoffId) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    return this.handleRequestCore(
      handoffId,
      `/handoff/${token}`,
      subPath,
      req,
      res,
      parsedBody,
    );
  }

  private runSerialized<T>(h: ActiveHandoff, fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      h.inFlight = true;
      try {
        return await fn();
      } finally {
        h.inFlight = false;
      }
    };
    const next = h.opChain.then(run, run);
    h.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async runWithPageRetry<T>(
    h: ActiveHandoff,
    op: (page: HandoffPageLike) => Promise<T>,
  ): Promise<T> {
    const page = await h.getPage();
    try {
      return await op(page);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!STALE_CDP_SESSION_RE.test(msg)) {
        throw err;
      }
      this.logger.debug(
        `Sessão CDP stale no handoff ${h.id} (${msg}); re-resolvendo página ativa e tentando novamente.`,
      );
      await new Promise((r) => setTimeout(r, 150));
      const freshPage = await h.getPage();
      return await op(freshPage);
    }
  }

  private async handleRequest(
    handoffId: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const h = this.handoffs.get(handoffId);
    const reqPath = (req.url || '/').split('?')[0];
    const prefix = h ? `/handoff/${h.token}` : '';

    if (!h || !reqPath.startsWith(prefix)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const subPath = reqPath.slice(prefix.length) || '/';
    return this.handleRequestCore(handoffId, prefix, subPath, req, res);
  }

  private async handleRequestCore(
    handoffId: string,
    prefix: string,
    subPath: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedBody?: Record<string, any>,
  ): Promise<void> {
    const h = this.handoffs.get(handoffId);
    if (!h) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    try {
      if (req.method === 'GET' && subPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(this.renderHtml(prefix, h.reason));
        return;
      }

      if (req.method === 'GET' && subPath === '/frame') {
        if (h.inFlight && h.lastFrame) {
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
          });
          res.end(h.lastFrame);
          return;
        }
        try {
          const bytes = await this.runSerialized(h, () =>
            this.runWithPageRetry(h, (p) => p.screenshot()),
          );
          const buf = Buffer.from(bytes);
          h.lastFrame = buf;
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
          });
          res.end(buf);
        } catch (err) {
          if (h.lastFrame) {
            this.logger.debug(
              `Erro transitório ao capturar frame do handoff ${h.id}; mantendo último frame: ${err instanceof Error ? err.message : String(err)}`,
            );
            res.writeHead(200, {
              'Content-Type': 'image/png',
              'Cache-Control': 'no-store',
            });
            res.end(h.lastFrame);
            return;
          }
          throw err;
        }
        return;
      }

      if (req.method === 'POST' && subPath === '/action') {
        const body =
          parsedBody !== undefined ? parsedBody : await this.readJsonBody(req);
        await this.runSerialized(h, () =>
          this.runWithPageRetry(h, async (page) => {
            if (body.type === 'click') {
              await page.click(Number(body.x || 0), Number(body.y || 0));
            } else if (body.type === 'scroll') {
              await page.scroll(
                Number(body.x || 640),
                Number(body.y || 400),
                Number(body.deltaX || 0),
                Number(body.deltaY || 300),
              );
            } else if (body.type === 'type' && typeof body.text === 'string') {
              await page.type(body.text);
            } else if (body.type === 'key' && typeof body.key === 'string') {
              await page.keyPress(body.key);
            }
          }),
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && subPath === '/release') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          Connection: 'close',
        });
        res.end(JSON.stringify({ released: true }));
        await this.releaseHandoff(handoffId);
        return;
      }

      res.writeHead(405);
      res.end();
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  private readJsonBody(
    req: http.IncomingMessage,
  ): Promise<Record<string, any>> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch {
          resolve({});
        }
      });
    });
  }

  private renderHtml(prefix: string, reason: string): string {
    const safeReason = reason.replace(/[<>&"]/g, '');
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>LioApply — Controle Manual</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;margin:0;padding:16px;display:flex;flex-direction:column;gap:12px;align-items:center}
.bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;max-width:1280px;width:100%}
input[type="text"],input[type="password"]{flex:1;min-width:220px;padding:8px;border-radius:6px;border:1px solid #444;background:#222;color:#fff}
label.mask{display:flex;align-items:center;gap:4px;font-size:13px;color:#ccc;cursor:pointer}
button{padding:8px 14px;border-radius:6px;border:0;cursor:pointer;font-weight:600;background:#333;color:#fff}
.ok{background:#16a34a}.frame{border:1px solid #333;max-width:100%;cursor:crosshair}#status{font-size:13px;color:#fca5a5}</style></head>
<body><div class="bar"><strong>🦁 LioApply Handoff:</strong><span>${safeReason}</span>
<button class="ok" onclick="release()">✅ Concluí — Devolver controle ao Lio</button>
<span id="status"></span></div>
<div class="bar"><input id="txt" type="text" placeholder="Digite texto para enviar ao campo focado..." onkeydown="if(event.key==='Enter')sendType()">
<label class="mask"><input type="checkbox" id="mask" onchange="document.getElementById('txt').type=this.checked?'password':'text'"> Ocultar texto</label>
<button onclick="sendType()">Enviar texto</button><button onclick="sendKey('Enter')">Enter</button>
<button onclick="sendKey('Tab')">Tab</button><button onclick="sendKey('Backspace')">Backspace</button>
<button onclick="sendScroll(400)">↓ Rolar</button><button onclick="sendScroll(-400)">↑ Rolar</button></div>
<img id="screen" class="frame" onclick="onImgClick(event)"/>
<script>
const P=${JSON.stringify(prefix)};
const img=document.getElementById('screen');
const statusEl=document.getElementById('status');
let alive=true,polling=false,pollTimer=null,lastObjectUrl=null;
async function refreshFrame(){
  if(!alive||polling)return;
  polling=true;
  try{
    const res=await fetch(P+'/frame?t='+Date.now(),{cache:'no-store'});
    if(res.ok){
      const blob=await res.blob();
      const nextUrl=URL.createObjectURL(blob);
      img.src=nextUrl;
      if(lastObjectUrl)URL.revokeObjectURL(lastObjectUrl);
      lastObjectUrl=nextUrl;
    }
  }catch{}
  finally{
    polling=false;
    if(alive){clearTimeout(pollTimer);pollTimer=setTimeout(refreshFrame,700);}
  }
}
refreshFrame();
async function post(u,b){
  try{
    const res=await fetch(P+u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})});
    if(!res.ok){
      const data=await res.json().catch(()=>({}));
      statusEl.textContent=data.error||('Erro '+res.status);
    }else{
      statusEl.textContent='';
      if(u==='/action')setTimeout(refreshFrame,80);
    }
  }catch(e){
    statusEl.textContent='Falha de conexão';
  }
}
function onImgClick(e){const r=img.getBoundingClientRect();if(!img.naturalWidth||!r.width)return;const x=Math.round((e.clientX-r.left)*(img.naturalWidth/r.width));const y=Math.round((e.clientY-r.top)*(img.naturalHeight/r.height));post('/action',{type:'click',x,y});}
function sendType(){const el=document.getElementById('txt');if(!el.value)return;post('/action',{type:'type',text:el.value});el.value='';}
function sendKey(key){post('/action',{type:'key',key});}
function sendScroll(deltaY){post('/action',{type:'scroll',deltaY});}
async function release(){alive=false;clearTimeout(pollTimer);await post('/release');if(lastObjectUrl)URL.revokeObjectURL(lastObjectUrl);document.body.innerHTML='<h2>✅ Controle devolvido ao Lio!</h2><p>Você pode fechar esta aba e responder <b>pronto</b> na CLI ou WhatsApp.</p>';}
</script></body></html>`;
  }
}
