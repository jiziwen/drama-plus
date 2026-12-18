import http from 'node:http'
import type { PipelineStateStore } from './state-store.js'
import type { AgyEvent, PipelineState } from './types.js'

const LOOPBACK_HOST = '127.0.0.1'

function renderDashboardHtml(port: number): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>小李短剧 · 本机 Agy 全链路总控台 (127.0.0.1:${port})</title>
<style>
  :root {
    --bg: #0b1017; --surface: #121a24; --surface-2: #182230; --border: #253347;
    --text: #e6eef8; --muted: #8fa3bd; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --err: #ef4444;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: var(--bg); color: var(--text); }
  header { padding: 16px 24px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; background: var(--surface); }
  .badge { font-size: 12px; padding: 3px 10px; border-radius: 999px; background: rgba(56,189,248,.14); color: var(--accent); border: 1px solid rgba(56,189,248,.3); }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 20px 24px; display: grid; gap: 16px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
  .label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .val { font-size: 24px; font-weight: 700; }
  .sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; background: var(--surface-2); }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 12px; font-weight: 600; }
  .st-done { background: rgba(34,197,94,.16); color: var(--ok); }
  .st-running { background: rgba(56,189,248,.16); color: var(--accent); }
  .st-cooldown { background: rgba(245,158,11,.16); color: var(--warn); }
  .st-failed { background: rgba(239,68,68,.16); color: var(--err); }
  .st-pending, .st-skipped { background: rgba(143,163,189,.14); color: var(--muted); }
  #events { max-height: 360px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; }
  .ev { padding: 4px 8px; border-bottom: 1px dashed rgba(37,51,71,.6); }
  .ev-ts { color: var(--muted); margin-right: 8px; }
  .ev-lbl { color: var(--accent); margin-right: 8px; font-weight: 600; }
  .ev-error { color: var(--err); }
  .ev-cooldown { color: var(--warn); }
  .ev-done { color: var(--ok); }
</style>
</head>
<body>
  <header>
    <div>
      <strong style="font-size:16px">小李短剧 · 本机 Agy 全链路总控台</strong>
      <span style="color:var(--muted);font-size:12px;margin-left:10px">严格 127.0.0.1 本机回环 · 零反代 · 直连业务 API 落库</span>
    </div>
    <span class="badge" id="hdr-status">连接中...</span>
  </header>
  <div class="wrap">
    <div class="cards">
      <div class="card"><div class="label">项目与任务</div><div class="val" id="m-project">-</div><div class="sub" id="m-target">-</div></div>
      <div class="card"><div class="label">本机 Agy 并发槽</div><div class="val" id="m-workers">0 / 0</div><div class="sub" id="m-cooldown">正常无冷却</div></div>
      <div class="card"><div class="label">三阶段进度</div><div class="val" id="m-progress">0 / 0</div><div class="sub" id="m-breakdown">-</div></div>
      <div class="card"><div class="label">锁定模型</div><div class="val" style="font-size:18px" id="m-model">-</div><div class="sub" id="m-job">-</div></div>
    </div>
    <div class="card">
      <div class="label" style="margin-bottom:10px">分集三阶段联动明细（小说→剧本 · 剧本→分镜直写 · 托管精修开抽）</div>
      <table>
        <thead><tr><th>集数</th><th>标题</th><th>阶段1 剧本</th><th>阶段2 分镜</th><th>直写线上</th><th>阶段3 托管</th><th>最近备注</th></tr></thead>
        <tbody id="ep-rows"><tr><td colspan="7" style="color:var(--muted)">暂无分集记录</td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <div class="label" style="margin-bottom:8px">实时事件流（NDJSON / 工具调用 / 429 冷却）</div>
      <div id="events"></div>
    </div>
  </div>
<script>
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const pill = st => '<span class="pill st-' + esc(st) + '">' + esc(st) + '</span>';

function renderState(s) {
  document.getElementById('hdr-status').textContent = (s.status || 'idle').toUpperCase();
  document.getElementById('m-project').textContent = s.projectTitle || s.config?.dramaName || '-';
  document.getElementById('m-target').textContent = (s.config?.baseUrl || '-') + (s.projectId ? ' · ' + s.projectId.slice(0, 16) : '');
  document.getElementById('m-workers').textContent = (s.activeAgyWorkers || 0) + ' / ' + (s.maxAgyConcurrency || 0);
  document.getElementById('m-cooldown').textContent = s.cooldownUntil ? ('429 冷却至 ' + s.cooldownUntil.slice(11, 19)) : '正常无 429 冷却';
  const sum = s.summary || { totalEpisodes: 0, scriptDone: 0, importedDone: 0, custodyDone: 0 };
  document.getElementById('m-progress').textContent = sum.custodyDone + ' / ' + sum.totalEpisodes;
  document.getElementById('m-breakdown').textContent = '剧本 ' + sum.scriptDone + ' · 分镜直写 ' + sum.importedDone + ' · 托管 ' + sum.custodyDone;
  document.getElementById('m-model').textContent = s.config?.model || '-';
  document.getElementById('m-job').textContent = 'Job: ' + (s.jobId || '-');

  const eps = Object.values(s.episodes || {}).sort((a, b) => a.episodeNumber - b.episodeNumber);
  const tbody = document.getElementById('ep-rows');
  if (!eps.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="color:var(--muted)">等待分集载入...</td></tr>';
    return;
  }
  tbody.innerHTML = eps.map(e => '<tr>'
    + '<td><strong>第 ' + e.episodeNumber + ' 集</strong></td>'
    + '<td>' + esc(e.title || '-') + '</td>'
    + '<td>' + pill(e.scriptStatus) + '</td>'
    + '<td>' + pill(e.storyboardStatus) + '</td>'
    + '<td>' + (e.importedToRemote ? pill('done') : pill('pending')) + '</td>'
    + '<td>' + pill(e.custodyStatus) + '</td>'
    + '<td style="color:var(--muted)">' + esc(e.lastError || (e.appliedToRemote ? '精修已直写线上' : '-')) + '</td>'
    + '</tr>').join('');
}

function appendEvent(ev) {
  const box = document.getElementById('events');
  const div = document.createElement('div');
  div.className = 'ev ev-' + (ev.kind || 'info');
  div.innerHTML = '<span class="ev-ts">' + esc((ev.ts || '').slice(11, 19)) + '</span>'
    + '<span class="ev-lbl">[' + esc(ev.label || 'System') + ']</span>'
    + '<span>' + esc(ev.detail || '') + '</span>';
  box.appendChild(div);
  while (box.children.length > 200) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

fetch('/api/state').then(r => r.json()).then(data => {
  renderState(data.state);
  (data.events || []).forEach(appendEvent);
});

const es = new EventSource('/api/stream');
es.addEventListener('update', e => {
  const payload = JSON.parse(e.data);
  if (payload.state) renderState(payload.state);
  if (payload.event) appendEvent(payload.event);
});
</script>
</body>
</html>`
}

export interface LocalDashboardHandle {
  url: string
  close: () => Promise<void>
}

/**
 * Strictly 127.0.0.1 loopback-only dashboard server.
 * Never binds 0.0.0.0 and never exposes or proxies any Agy credentials/tokens.
 */
export async function startLocalDashboard(
  store: PipelineStateStore,
  port = 4399,
): Promise<LocalDashboardHandle> {
  const sseClients = new Set<http.ServerResponse>()

  const unsubscribe = store.subscribe((event: AgyEvent, state: PipelineState) => {
    const chunk = `event: update\ndata: ${JSON.stringify({ event, state })}\n\n`
    for (const res of sseClients) {
      try {
        res.write(chunk)
      } catch {
        sseClients.delete(res)
      }
    }
  })

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0]
    if (urlPath === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ state: store.snapshot(), events: store.events() }))
      return
    }
    if (urlPath === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      res.write(`event: update\ndata: ${JSON.stringify({ state: store.snapshot() })}\n\n`)
      sseClients.add(res)
      req.on('close', () => { sseClients.delete(res) })
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(renderDashboardHtml(port))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, LOOPBACK_HOST, () => resolve())
  })

  const url = `http://${LOOPBACK_HOST}:${port}`
  return {
    url,
    async close() {
      unsubscribe()
      for (const res of sseClients) {
        try { res.end() } catch { /* ignore */ }
      }
      sseClients.clear()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
