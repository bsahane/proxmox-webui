import { Router, type Request, type Response } from 'express';
import https from 'node:https';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import { authCookie, NODE_RE, verifyTicketIdentity } from './proxmox.js';
import { nodeDecryptedToken } from './nodes.js';
import { authorizeGuestAccess, resolveRegisteredNode } from './studentAccess.js';
import { logger } from '../utils/logger.js';

/**
 * Cross-node console proxy for standalone Proxmox servers.
 *
 * Scopes each console iframe under `/api/console/:nodeSlug/:type/:vmid`, rewriting static assets,
 * XHR/fetch calls (`vncproxy`, `termproxy`), and WebSockets (`vncwebsocket`) to that exact
 * `(nodeSlug, type, vmid)` session and authenticating upstream with the target node's controller token.
 * Strict path allowlisting guarantees a student can never invoke any other API endpoint or VMID on a worker node.
 */

export function buildConsoleInterceptorScript(basePrefix: string): string {
  const safePrefix = JSON.stringify(`${basePrefix}/pve`);
  return `<script>
(function(){
  try { delete window.VideoDecoder; } catch (_) {}
  var P = ${safePrefix};
  function rw(u) {
    if (typeof u !== 'string') return u;
    if (/^\\/(api2|novnc|xtermjs|pve2|pwt)\\//.test(u)) return P + u;
    try {
      var parsed = new URL(u, window.location.href);
      if (parsed.host === window.location.host && /^\\/(api2|novnc|xtermjs|pve2|pwt)\\//.test(parsed.pathname)) {
        parsed.pathname = P + parsed.pathname;
        return parsed.toString();
      }
    } catch (_) {}
    return u;
  }
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url) {
    var args = Array.prototype.slice.call(arguments);
    args[1] = rw(url);
    return origOpen.apply(this, args);
  };
  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function(input, init) {
      if (typeof input === 'string') input = rw(input);
      else if (input && typeof input.url === 'string') input = new Request(rw(input.url), input);
      return origFetch.call(this, input, init);
    };
  }
  var OrigWS = window.WebSocket;
  if (OrigWS) {
    var PatchedWS = function(url, protocols) {
      var target = rw(typeof url === 'string' ? url : String(url));
      return protocols !== undefined ? new OrigWS(target, protocols) : new OrigWS(target);
    };
    PatchedWS.prototype = OrigWS.prototype;
    PatchedWS.CONNECTING = OrigWS.CONNECTING;
    PatchedWS.OPEN = OrigWS.OPEN;
    PatchedWS.CLOSING = OrigWS.CLOSING;
    PatchedWS.CLOSED = OrigWS.CLOSED;
    window.WebSocket = PatchedWS;
  }
})();
</script>`;
}

export function rewriteConsoleHtml(html: string, basePrefix: string): string {
  const rewrittenAssets = html.replace(
    /\b(href|src)=(["'])\/(novnc|xtermjs|pve2|pwt)\//g,
    `$1=$2${basePrefix}/pve/$3/`,
  );
  const script = buildConsoleInterceptorScript(basePrefix);
  if (/<head(\s[^>]*)?>/i.test(rewrittenAssets)) {
    return rewrittenAssets.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${script}`);
  }
  return `${script}${rewrittenAssets}`;
}

export function classifyConsoleSubpath(
  subpath: string,
  expectedPveNode: string,
  expectedType: 'qemu' | 'lxc',
  expectedVmid: number,
): 'asset' | 'api' | 'ws' | null {
  const pathOnly = subpath.split('?')[0] ?? '';
  if (!pathOnly.startsWith('/') || pathOnly.includes('..')) return null;

  if (/^\/(novnc|xtermjs|pve2|pwt)\/[A-Za-z0-9._/@+-]+$/.test(pathOnly)) {
    return 'asset';
  }

  const apiMatch = /^\/api2\/(json|extjs)\/nodes\/([^/]+)\/(qemu|lxc)\/(\d+)\/(vncproxy|termproxy|status\/current)$/.exec(pathOnly);
  if (apiMatch) {
    const [, , pveNode, gType, idRaw] = apiMatch;
    if (pveNode === expectedPveNode && gType === expectedType && Number(idRaw) === expectedVmid) {
      return 'api';
    }
    return null;
  }

  const wsMatch = /^\/api2\/json\/nodes\/([^/]+)\/(qemu|lxc)\/(\d+)\/vncwebsocket$/.exec(pathOnly);
  if (wsMatch) {
    const [, pveNode, gType, idRaw] = wsMatch;
    if (pveNode === expectedPveNode && gType === expectedType && Number(idRaw) === expectedVmid) {
      return 'ws';
    }
    return null;
  }

  return null;
}

function upstreamHeaders(
  token: string,
  callerTicket: string,
  callerCsrf: string,
  host: string,
  port: number,
): Record<string, string> {
  const h: Record<string, string> = {
    Host: `${host}:${port}`,
    'Accept-Encoding': 'identity',
  };
  if (token) {
    h.Authorization = `PVEAPIToken=${token}`;
  } else {
    h.Cookie = `PVEAuthCookie=${encodeURIComponent(callerTicket)}`;
    if (callerCsrf) h.CSRFPreventionToken = callerCsrf;
  }
  return h;
}

function proxyHttpToProxmox(opts: {
  host: string;
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Buffer;
  onResponse: (status: number, headers: IncomingMessage['headers'], stream: IncomingMessage) => void;
  onError: (err: Error) => void;
}) {
  const reqHeaders: Record<string, string> = { ...opts.headers };
  if (opts.body && opts.body.length > 0) {
    reqHeaders['Content-Length'] = String(opts.body.length);
  }
  const upstream = https.request(
    {
      hostname: opts.host,
      port: opts.port,
      method: opts.method,
      path: opts.path,
      headers: reqHeaders,
      rejectUnauthorized: false,
      timeout: 30_000,
    },
    (res) => opts.onResponse(res.statusCode ?? 502, res.headers, res),
  );
  upstream.on('error', opts.onError);
  upstream.on('timeout', () => upstream.destroy(new Error('Proxmox console upstream timed out')));
  if (opts.body && opts.body.length > 0) upstream.write(opts.body);
  upstream.end();
}

export const consoleRouter = Router();

// Entry HTML iframe: GET /api/console/:nodeSlug/:type/:vmid?name=servera
consoleRouter.get('/:nodeSlug/:type/:vmid', async (req: Request, res: Response) => {
  try {
    const ticket = authCookie(req.headers.cookie);
    if (!ticket) {
      res.status(401).send('Sign in to Exam Lab first.');
      return;
    }
    const { nodeSlug, type } = req.params;
    const vmid = Number(req.params.vmid);
    if (!NODE_RE.test(nodeSlug) || (type !== 'qemu' && type !== 'lxc') || !Number.isInteger(vmid) || vmid < 1) {
      res.status(400).send('Invalid machine parameters.');
      return;
    }

    const access = await authorizeGuestAccess(ticket, nodeSlug, vmid, 'VM.Console');
    if (!access || access.guest.type !== type) {
      res.status(403).send('You do not have console access to this machine.');
      return;
    }

    const vmname = String(req.query.name || access.guest.name || `${type}-${vmid}`);
    const query = new URLSearchParams({
      console: type === 'qemu' ? 'kvm' : 'lxc',
      [type === 'qemu' ? 'novnc' : 'xtermjs']: '1',
      vmid: String(vmid),
      vmname,
      node: access.pveNode,
      resize: 'scale',
    });

    const token = nodeDecryptedToken(access.node);
    const basePrefix = `/api/console/${encodeURIComponent(access.node.slug)}/${type}/${vmid}`;

    proxyHttpToProxmox({
      host: access.node.host,
      port: access.node.port,
      method: 'GET',
      path: `/?${query.toString()}`,
      headers: upstreamHeaders(token, ticket, '', access.node.host, access.node.port),
      onResponse: (status, headers, stream) => {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          const html = Buffer.concat(chunks).toString('utf8');
          const rewritten = rewriteConsoleHtml(html, basePrefix);
          res
            .status(status)
            .set('Content-Type', String(headers['content-type'] ?? 'text/html; charset=utf-8'))
            .set('Cache-Control', 'no-store')
            .send(rewritten);
        });
      },
      onError: (err) => {
        logger.error(`Console HTML fetch failed on ${access.node.slug}: ${err.message}`);
        res.status(502).send('Could not connect to the Proxmox console server.');
      },
    });
  } catch (err) {
    logger.error('Console entry error', err);
    res.status(500).send('Console error.');
  }
});

// Scoped static assets & vncproxy/termproxy calls inside the iframe
consoleRouter.all('/:nodeSlug/:type/:vmid/pve/*', async (req: Request, res: Response) => {
  try {
    const ticket = authCookie(req.headers.cookie);
    if (!ticket) {
      res.status(401).json({ message: 'Sign in first.' });
      return;
    }
    const { nodeSlug, type } = req.params;
    const vmid = Number(req.params.vmid);
    if (!NODE_RE.test(nodeSlug) || (type !== 'qemu' && type !== 'lxc') || !Number.isInteger(vmid) || vmid < 1) {
      res.status(400).json({ message: 'Invalid machine.' });
      return;
    }

    const prefix = `/api/console/${req.params.nodeSlug}/${req.params.type}/${req.params.vmid}/pve`;
    const subpath = req.originalUrl.startsWith(prefix)
      ? req.originalUrl.slice(prefix.length)
      : `/${req.params[0] ?? ''}`;

    // Static /novnc, /xtermjs, /pve2 assets only need a valid signed-in user + resolved node
    if (/^\/(novnc|xtermjs|pve2|pwt)\//.test(subpath) && !subpath.includes('..')) {
      const caller = await verifyTicketIdentity(ticket);
      const node = caller ? await resolveRegisteredNode(nodeSlug) : null;
      if (!caller || !node) {
        res.status(403).end();
        return;
      }
      if (classifyConsoleSubpath(subpath, node.pve_node, type, vmid) !== 'asset') {
        res.status(403).end();
        return;
      }
      const token = nodeDecryptedToken(node);
      proxyHttpToProxmox({
        host: node.host,
        port: node.port,
        method: 'GET',
        path: subpath,
        headers: upstreamHeaders(token, ticket, '', node.host, node.port),
        onResponse: (status, headers, stream) => {
          if (headers['content-type']) res.set('Content-Type', String(headers['content-type']));
          if (headers['cache-control']) res.set('Cache-Control', String(headers['cache-control']));
          res.status(status);
          stream.pipe(res);
        },
        onError: () => res.status(502).end(),
      });
      return;
    }

    // API calls (vncproxy / termproxy / status/current): full guest ownership check + strict allowlist
    const csrf = req.get('CSRFPreventionToken') ?? '';
    const access = await authorizeGuestAccess(ticket, nodeSlug, vmid, 'VM.Console', csrf);
    if (!access || access.guest.type !== type) {
      res.status(403).json({ message: 'Console access denied.' });
      return;
    }
    if (classifyConsoleSubpath(subpath, access.pveNode, type, vmid) !== 'api') {
      res.status(403).json({ message: 'Endpoint not permitted through console proxy.' });
      return;
    }

    let bodyBuf: Buffer | undefined;
    const headers = upstreamHeaders(nodeDecryptedToken(access.node), ticket, csrf, access.node.host, access.node.port);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && typeof req.body === 'object') {
      const formStr = new URLSearchParams(
        Object.entries(req.body as Record<string, unknown>)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]): [string, string] => [k, String(v)]),
      ).toString();
      bodyBuf = Buffer.from(formStr, 'utf8');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    proxyHttpToProxmox({
      host: access.node.host,
      port: access.node.port,
      method: req.method,
      path: subpath,
      headers,
      body: bodyBuf,
      onResponse: (status, respHeaders, stream) => {
        if (respHeaders['content-type']) res.set('Content-Type', String(respHeaders['content-type']));
        res.status(status);
        stream.pipe(res);
      },
      onError: (err) => {
        logger.error(`Console API proxy failed on ${access.node.slug}: ${err.message}`);
        res.status(502).json({ message: 'Failed to reach Proxmox console endpoint.' });
      },
    });
  } catch (err) {
    logger.error('Console proxy route error', err);
    res.status(500).json({ message: 'Console proxy error.' });
  }
});

const WS_ROUTE_RE = /^\/api\/console\/([^/]+)\/(qemu|lxc)\/(\d+)\/pve(\/api2\/json\/nodes\/.+)$/;

/** Attach raw TLS WebSocket upgrade relay for `/api/console/:nodeSlug/:type/:vmid/pve/.../vncwebsocket`. */
export function attachConsoleWebSocketUpgrade(server: HttpServer): void {
  server.on('upgrade', async (req: IncomingMessage, clientSocket: Duplex, head: Buffer) => {
    const url = req.url ?? '';
    const m = WS_ROUTE_RE.exec(url);
    if (!m) return;

    const deny = (code: number, text: string) => {
      try {
        clientSocket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
      } catch {
        /* ignore */
      }
      clientSocket.destroy();
    };

    try {
      const nodeSlug = decodeURIComponent(m[1]);
      const type = m[2] as 'qemu' | 'lxc';
      const vmid = Number(m[3]);
      const subpath = m[4];

      const ticket = authCookie(req.headers.cookie);
      if (!ticket || !NODE_RE.test(nodeSlug) || !Number.isInteger(vmid) || vmid < 1) {
        deny(401, 'Unauthorized');
        return;
      }

      const access = await authorizeGuestAccess(ticket, nodeSlug, vmid, 'VM.Console');
      if (!access || access.guest.type !== type) {
        deny(403, 'Forbidden');
        return;
      }
      if (classifyConsoleSubpath(subpath, access.pveNode, type, vmid) !== 'ws') {
        deny(403, 'Forbidden');
        return;
      }

      const token = nodeDecryptedToken(access.node);
      const upstreamSocket = tls.connect({
        host: access.node.host,
        port: access.node.port,
        rejectUnauthorized: false,
        servername: access.node.host,
      });

      upstreamSocket.setNoDelay(true);
      if ('setNoDelay' in clientSocket && typeof (clientSocket as any).setNoDelay === 'function') {
        (clientSocket as any).setNoDelay(true);
      }

      upstreamSocket.once('secureConnect', () => {
        const lines = [
          `GET ${subpath} HTTP/1.1`,
          `Host: ${access.node.host}:${access.node.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
        ];
        if (req.headers['sec-websocket-key']) lines.push(`Sec-WebSocket-Key: ${req.headers['sec-websocket-key']}`);
        if (req.headers['sec-websocket-version']) lines.push(`Sec-WebSocket-Version: ${req.headers['sec-websocket-version']}`);
        if (req.headers['sec-websocket-protocol']) lines.push(`Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}`);
        if (req.headers['sec-websocket-extensions']) lines.push(`Sec-WebSocket-Extensions: ${req.headers['sec-websocket-extensions']}`);
        if (token) {
          lines.push(`Authorization: PVEAPIToken=${token}`);
        } else {
          lines.push(`Cookie: PVEAuthCookie=${encodeURIComponent(ticket)}`);
        }
        lines.push('', '');
        upstreamSocket.write(lines.join('\r\n'));
        if (head && head.length > 0) upstreamSocket.write(head);

        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });

      const cleanup = () => {
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
        if (!clientSocket.destroyed) clientSocket.destroy();
      };
      upstreamSocket.on('error', (err) => {
        logger.warn(`Console WS upstream error on ${access.node.slug}: ${err.message}`);
        cleanup();
      });
      clientSocket.on('error', cleanup);
      upstreamSocket.on('close', cleanup);
      clientSocket.on('close', cleanup);
    } catch (err) {
      logger.error('Console WS upgrade failure', err);
      deny(500, 'Internal Server Error');
    }
  });
}
