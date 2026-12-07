export function renderApplicationBoardHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LioApply — Acompanhamento de Vagas</title>
  <style>
    :root {
      --bg: #0b0f19;
      --surface: #131a2a;
      --surface-2: #1b2438;
      --border: #27324a;
      --text: #e6edf7;
      --muted: #93a2bd;
      --accent: #3b82f6;
      --accent-hover: #2563eb;
      --ok: #10b981;
      --warn: #f59e0b;
      --danger: #ef4444;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 20px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 18px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }
    h1 { font-size: 1.35rem; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select, textarea, button {
      font: inherit;
      color: var(--text);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 0.88rem;
    }
    button {
      cursor: pointer;
      background: var(--surface-2);
      transition: background 0.15s, border-color 0.15s;
    }
    button:hover { border-color: var(--accent); }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
    button.primary:hover { background: var(--accent-hover); }
    button.danger { color: #fca5a5; border-color: #7f1d1d; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .kpi .label { font-size: 0.76rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi .val { font-size: 1.5rem; font-weight: 700; margin-top: 4px; }
    .status-msg { margin-bottom: 12px; font-size: 0.86rem; color: var(--muted); }
    .kanban {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(235px, 1fr));
      gap: 12px;
      align-items: start;
    }
    .col {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px;
      min-height: 220px;
    }
    .col-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.85rem;
      font-weight: 600;
      padding-bottom: 8px;
      margin-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .badge {
      background: var(--surface-2);
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 0.75rem;
      color: var(--muted);
    }
    .card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      margin-bottom: 8px;
      cursor: grab;
    }
    .card h3 { font-size: 0.92rem; margin-bottom: 3px; }
    .card .company { font-size: 0.8rem; color: var(--muted); margin-bottom: 6px; }
    .card .meta { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-top: 8px; }
    .card a { color: #60a5fa; text-decoration: none; font-size: 0.78rem; }
    table {
      width: 100%;
      border-collapse: collapse;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
    }
    th, td {
      text-align: left;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      font-size: 0.87rem;
    }
    th { color: var(--muted); font-weight: 600; background: var(--surface-2); }
    .hidden { display: none !important; }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0, 0, 0, 0.65);
      display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 50;
    }
    .modal {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      width: 100%; max-width: 500px; padding: 18px; max-height: 90vh; overflow-y: auto;
    }
    .modal h2 { font-size: 1.1rem; margin-bottom: 12px; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .field label { font-size: 0.8rem; color: var(--muted); }
    .timeline { margin-top: 10px; border-top: 1px solid var(--border); padding-top: 10px; font-size: 0.8rem; color: var(--muted); }
    .timeline li { margin-bottom: 6px; list-style: none; }
  </style>
</head>
<body>
  <header>
    <h1>🚀 LioApply — Vagas Aplicadas</h1>
    <div class="toolbar">
      <input id="apiKeyInput" type="password" placeholder="API Key (HTTP_API_KEY)" style="width:180px" />
      <input id="searchInput" type="search" placeholder="Filtrar cargo ou empresa..." />
      <button id="toggleViewBtn">📋 Visão Tabela</button>
      <button id="syncEmailBtn">🔄 Sincronizar E-mail</button>
      <button id="newJobBtn" class="primary">+ Nova Vaga</button>
    </div>
  </header>

  <div id="statusMsg" class="status-msg">Carregando candidaturas...</div>
  <section id="kpis" class="kpis"></section>
  <section id="kanbanView" class="kanban"></section>
  <section id="tableView" class="hidden">
    <table>
      <thead>
        <tr>
          <th>ID</th><th>Cargo</th><th>Empresa</th><th>Status</th><th>Atualizado</th><th>Ações</th>
        </tr>
      </thead>
      <tbody id="tableBody"></tbody>
    </table>
  </section>

  <div id="modalBackdrop" class="modal-backdrop hidden">
    <div class="modal">
      <h2 id="modalTitle">Nova Candidatura</h2>
      <input type="hidden" id="editId" />
      <div class="field" id="sentJobField">
        <label>ID do Digest WhatsApp (opcional — ex.: 42)</label>
        <input id="fSentJobId" type="number" placeholder="Preenche dados automaticamente se existir" />
      </div>
      <div class="field">
        <label>Cargo *</label>
        <input id="fTitle" type="text" placeholder="Desenvolvedor Full Stack Pleno" />
      </div>
      <div class="field">
        <label>Empresa</label>
        <input id="fCompany" type="text" placeholder="Acme Corp" />
      </div>
      <div class="field">
        <label>URL da Vaga</label>
        <input id="fUrl" type="url" placeholder="https://..." />
      </div>
      <div class="field">
        <label>Status</label>
        <select id="fStatus"></select>
      </div>
      <div class="field">
        <label>Notas</label>
        <textarea id="fNotes" rows="3" placeholder="Anotações, recrutador, pretensão..."></textarea>
      </div>
      <ul id="eventTimeline" class="timeline hidden"></ul>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
        <button id="deleteBtn" class="danger hidden">Excluir</button>
        <button id="cancelModalBtn">Cancelar</button>
        <button id="saveModalBtn" class="primary">Salvar</button>
      </div>
    </div>
  </div>

  <script>
    const COLUMNS = [
      ['saved', '📌 Salvas'],
      ['applied', '📨 Aplicadas'],
      ['screening', '🔎 Triagem'],
      ['technical_test', '💻 Teste Técnico'],
      ['interview', '🗣️ Entrevista'],
      ['offer', '🎉 Proposta'],
      ['rejected', '❌ Negativa'],
      ['skipped', '⏭️ Ignoradas'],
    ];

    let apps = [];
    let viewMode = 'kanban';
    const apiKeyInput = document.getElementById('apiKeyInput');
    apiKeyInput.value = localStorage.getItem('lioapply_api_key') || '';
    apiKeyInput.addEventListener('change', () => {
      localStorage.setItem('lioapply_api_key', apiKeyInput.value.trim());
      loadApps();
    });

    const fStatus = document.getElementById('fStatus');
    COLUMNS.forEach(([val, label]) => {
      const opt = document.createElement('option');
      opt.value = val; opt.textContent = label;
      fStatus.appendChild(opt);
    });

    function setStatus(msg) { document.getElementById('statusMsg').textContent = msg; }
    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    async function api(path, opts = {}) {
      const key = apiKeyInput.value.trim();
      const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
      if (key) headers['x-api-key'] = key;
      const res = await fetch(path, Object.assign({}, opts, { headers }));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
      return data;
    }

    async function loadApps() {
      try {
        const data = await api('/applications?includeEvents=true');
        apps = data.applications || [];
        renderKpis(data.summary);
        render();
        setStatus('Armazenamento: ' + (data.summary?.storageBackend || 'ativo') + ' • ' + apps.length + ' vaga(s).');
      } catch (err) {
        setStatus('⚠️ ' + err.message + ' (informe a HTTP_API_KEY / apiKey no topo se necessário).');
      }
    }

    function renderKpis(summary) {
      const by = (summary && summary.byStatus) || {};
      const items = [
        ['Total', summary ? summary.total : 0],
        ['Aplicadas', by.applied || 0],
        ['Em Processo', (by.screening || 0) + (by.technical_test || 0) + (by.interview || 0)],
        ['Propostas', by.offer || 0],
        ['Negativas', by.rejected || 0],
      ];
      document.getElementById('kpis').innerHTML = items
        .map(([l, v]) => '<div class="kpi"><div class="label">' + esc(l) + '</div><div class="val">' + esc(v) + '</div></div>')
        .join('');
    }

    function filteredApps() {
      const q = document.getElementById('searchInput').value.trim().toLowerCase();
      if (!q) return apps;
      return apps.filter((a) => (a.title + ' ' + a.company + ' ' + (a.notes || '')).toLowerCase().includes(q));
    }

    function render() {
      const list = filteredApps();
      const kanbanEl = document.getElementById('kanbanView');
      const tableEl = document.getElementById('tableView');
      if (viewMode === 'kanban') {
        kanbanEl.classList.remove('hidden');
        tableEl.classList.add('hidden');
        kanbanEl.innerHTML = COLUMNS.map(([status, label]) => {
          const colApps = list.filter((a) => a.status === status);
          const cards = colApps.map((a) =>
            '<div class="card" draggable="true" data-id="' + a.id + '">' +
              '<h3>' + esc(a.title) + '</h3>' +
              '<div class="company">' + esc(a.company || 'Empresa não informada') + '</div>' +
              '<div class="meta">' +
                (a.url ? '<a href="' + esc(a.url) + '" target="_blank" rel="noopener">Abrir vaga ↗</a>' : '<span></span>') +
                '<button data-edit="' + a.id + '" style="padding:3px 8px;font-size:0.75rem">Detalhes</button>' +
              '</div>' +
            '</div>'
          ).join('');
          return '<div class="col" data-status="' + status + '">' +
            '<div class="col-header"><span>' + label + '</span><span class="badge">' + colApps.length + '</span></div>' +
            cards +
          '</div>';
        }).join('');
        bindKanbanEvents();
      } else {
        kanbanEl.classList.add('hidden');
        tableEl.classList.remove('hidden');
        document.getElementById('tableBody').innerHTML = list.map((a) => {
          const opts = COLUMNS.map(([v, l]) =>
            '<option value="' + v + '"' + (a.status === v ? ' selected' : '') + '>' + l + '</option>'
          ).join('');
          return '<tr>' +
            '<td>#' + a.id + '</td>' +
            '<td>' + (a.url ? '<a href="' + esc(a.url) + '" target="_blank" style="color:#60a5fa">' + esc(a.title) + '</a>' : esc(a.title)) + '</td>' +
            '<td>' + esc(a.company) + '</td>' +
            '<td><select data-quick-status="' + a.id + '">' + opts + '</select></td>' +
            '<td>' + esc(new Date(a.updatedAt).toLocaleDateString('pt-BR')) + '</td>' +
            '<td><button data-edit="' + a.id + '">Editar</button></td>' +
          '</tr>';
        }).join('');
      }

      document.querySelectorAll('[data-edit]').forEach((btn) =>
        btn.addEventListener('click', () => openModal(Number(btn.getAttribute('data-edit'))))
      );
      document.querySelectorAll('[data-quick-status]').forEach((sel) =>
        sel.addEventListener('change', async () => {
          await updateStatus(Number(sel.getAttribute('data-quick-status')), sel.value);
        })
      );
    }

    function bindKanbanEvents() {
      let draggedId = null;
      document.querySelectorAll('.card').forEach((c) => {
        c.addEventListener('dragstart', () => { draggedId = Number(c.getAttribute('data-id')); });
      });
      document.querySelectorAll('.col').forEach((col) => {
        col.addEventListener('dragover', (e) => e.preventDefault());
        col.addEventListener('drop', async () => {
          const targetStatus = col.getAttribute('data-status');
          if (draggedId && targetStatus) await updateStatus(draggedId, targetStatus);
        });
      });
    }

    async function updateStatus(id, status) {
      try {
        await api('/applications/' + id, { method: 'PATCH', body: JSON.stringify({ status }) });
        await loadApps();
      } catch (err) { setStatus('⚠️ Erro ao atualizar: ' + err.message); }
    }

    function openModal(id) {
      const backdrop = document.getElementById('modalBackdrop');
      const timeline = document.getElementById('eventTimeline');
      const delBtn = document.getElementById('deleteBtn');
      const sentField = document.getElementById('sentJobField');
      backdrop.classList.remove('hidden');

      if (!id) {
        document.getElementById('modalTitle').textContent = 'Nova Candidatura';
        document.getElementById('editId').value = '';
        document.getElementById('fSentJobId').value = '';
        document.getElementById('fTitle').value = '';
        document.getElementById('fCompany').value = '';
        document.getElementById('fUrl').value = '';
        document.getElementById('fStatus').value = 'applied';
        document.getElementById('fNotes').value = '';
        sentField.classList.remove('hidden');
        delBtn.classList.add('hidden');
        timeline.classList.add('hidden');
        return;
      }

      const app = apps.find((a) => a.id === id);
      if (!app) return;
      document.getElementById('modalTitle').textContent = 'Editar Candidatura #' + app.id;
      document.getElementById('editId').value = String(app.id);
      document.getElementById('fTitle').value = app.title || '';
      document.getElementById('fCompany').value = app.company || '';
      document.getElementById('fUrl').value = app.url || '';
      document.getElementById('fStatus').value = app.status;
      document.getElementById('fNotes').value = app.notes || '';
      sentField.classList.add('hidden');
      delBtn.classList.remove('hidden');

      if (app.events && app.events.length) {
        timeline.classList.remove('hidden');
        timeline.innerHTML = app.events.map((ev) =>
          '<li>• [' + esc(ev.source) + '] ' + esc(new Date(ev.createdAt).toLocaleString('pt-BR')) + ' — ' + esc(ev.summary) + '</li>'
        ).join('');
      } else {
        timeline.classList.add('hidden');
      }
    }

    document.getElementById('searchInput').addEventListener('input', render);
    document.getElementById('toggleViewBtn').addEventListener('click', (e) => {
      viewMode = viewMode === 'kanban' ? 'table' : 'kanban';
      e.target.textContent = viewMode === 'kanban' ? '📋 Visão Tabela' : '🗂️ Visão Kanban';
      render();
    });
    document.getElementById('newJobBtn').addEventListener('click', () => openModal(null));
    document.getElementById('cancelModalBtn').addEventListener('click', () => {
      document.getElementById('modalBackdrop').classList.add('hidden');
    });
    document.getElementById('saveModalBtn').addEventListener('click', async () => {
      const id = document.getElementById('editId').value;
      const payload = {
        title: document.getElementById('fTitle').value.trim() || undefined,
        company: document.getElementById('fCompany').value.trim(),
        url: document.getElementById('fUrl').value.trim(),
        status: document.getElementById('fStatus').value,
        notes: document.getElementById('fNotes').value.trim(),
      };
      const sentJobId = document.getElementById('fSentJobId').value.trim();
      if (!id && sentJobId) payload.sentJobId = Number(sentJobId);

      try {
        if (id) {
          await api('/applications/' + id, { method: 'PATCH', body: JSON.stringify(payload) });
        } else {
          await api('/applications', { method: 'POST', body: JSON.stringify(payload) });
        }
        document.getElementById('modalBackdrop').classList.add('hidden');
        await loadApps();
      } catch (err) { alert('Erro: ' + err.message); }
    });
    document.getElementById('deleteBtn').addEventListener('click', async () => {
      const id = document.getElementById('editId').value;
      if (!id || !confirm('Remover esta candidatura?')) return;
      try {
        await api('/applications/' + id, { method: 'DELETE' });
        document.getElementById('modalBackdrop').classList.add('hidden');
        await loadApps();
      } catch (err) { alert('Erro: ' + err.message); }
    });
    document.getElementById('syncEmailBtn').addEventListener('click', async () => {
      setStatus('🔄 Verificando caixa de entrada via IMAP...');
      try {
        const res = await api('/applications/sync-email', { method: 'POST', body: '{}' });
        await loadApps();
        if (!res.enabled) {
          setStatus('ℹ️ E-mail não configurado (defina EMAIL_ADDRESS e EMAIL_APP_PASSWORD no .env).');
        } else {
          setStatus('✅ Sync concluído: ' + res.scannedEmails + ' e-mail(s) lidos, ' + res.updatesApplied.length + ' atualização(ões).');
        }
      } catch (err) { setStatus('⚠️ Erro no sync de e-mail: ' + err.message); }
    });

    loadApps();
  </script>
</body>
</html>`;
}
