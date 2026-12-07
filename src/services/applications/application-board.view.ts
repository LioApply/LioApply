export const renderApplicationBoardHtml = (): string => `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>LioApply — Vagas Aplicadas</title>
  <style>
    :root{--bg:#0b0f19;--s:#131a2a;--s2:#1b2438;--bd:#27324a;--tx:#e6edf7;--mu:#93a2bd;--ac:#3b82f6}
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,sans-serif;background:var(--bg);color:var(--tx);padding:20px}
    header,.bar,.meta{display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center}
    header{margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--bd)}
    input,select,textarea,button{font:inherit;color:var(--tx);background:var(--s);border:1px solid var(--bd);border-radius:8px;padding:7px 10px;font-size:.86rem}
    button{cursor:pointer;background:var(--s2)}button.primary{background:var(--ac);border-color:var(--ac);color:#fff;font-weight:600}
    button.danger{color:#fca5a5;border-color:#7f1d1d}
    .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:12px 0}
    .kpi,.col,table,.modal{background:var(--s);border:1px solid var(--bd);border-radius:10px}
    .kpi{padding:10px 12px}.kpi small{color:var(--mu);text-transform:uppercase;font-size:.72rem}.kpi b{display:block;font-size:1.4rem;margin-top:3px}
    .kanban{display:grid;grid-template-columns:repeat(auto-fit,minmax(225px,1fr));gap:10px;align-items:start}
    .col{padding:10px;min-height:200px}.col-h{display:flex;justify-content:space-between;font-size:.84rem;font-weight:600;padding-bottom:8px;margin-bottom:8px;border-bottom:1px solid var(--bd)}
    .card{background:var(--s2);border:1px solid var(--bd);border-radius:8px;padding:9px;margin-bottom:8px;cursor:grab}
    .card h4{font-size:.9rem}.card p,.msg,.tl{font-size:.8rem;color:var(--mu)}a{color:#60a5fa;text-decoration:none;font-size:.78rem}
    table{width:100%;border-collapse:collapse;overflow:hidden}th,td{padding:9px 11px;border-bottom:1px solid var(--bd);text-align:left;font-size:.85rem}th{background:var(--s2);color:var(--mu)}
    .hide{display:none!important}.bg{position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px}
    .modal{width:100%;max-width:480px;padding:16px;display:flex;flex-direction:column;gap:8px;max-height:90vh;overflow:auto}
  </style>
</head>
<body>
  <header>
    <h2>🚀 LioApply — Vagas Aplicadas</h2>
    <div class="bar">
      <input id="apiKey" type="password" placeholder="API Key" style="width:150px" />
      <input id="q" type="search" placeholder="Filtrar..." />
      <button id="viewBtn">📋 Visão Tabela</button>
      <button id="syncBtn">🔄 Sincronizar E-mail</button>
      <button id="newBtn" class="primary">+ Nova Vaga</button>
    </div>
  </header>
  <div id="msg" class="msg">Carregando...</div>
  <section id="kpis" class="kpis"></section>
  <section id="kanbanView" class="kanban"></section>
  <section id="tableView" class="hide"><table><thead><tr><th>ID</th><th>Cargo</th><th>Empresa</th><th>Status</th><th>Data</th><th></th></tr></thead><tbody id="tbody"></tbody></table></section>

  <div id="modalBg" class="bg hide">
    <div class="modal">
      <h3 id="mTitle">Nova Candidatura</h3>
      <input id="fId" type="hidden" />
      <input id="fSent" type="number" placeholder="ID do Digest WhatsApp (opcional)" />
      <input id="fTitle" placeholder="Cargo *" />
      <input id="fCompany" placeholder="Empresa" />
      <input id="fUrl" placeholder="URL da vaga" />
      <select id="fStatus"></select>
      <textarea id="fNotes" rows="3" placeholder="Notas..."></textarea>
      <ul id="tl" class="tl hide"></ul>
      <div class="bar" style="justify-content:flex-end">
        <button id="delBtn" class="danger hide">Excluir</button>
        <button id="closeBtn">Cancelar</button>
        <button id="saveBtn" class="primary">Salvar</button>
      </div>
    </div>
  </div>
  <script>
    const COLS=[['saved','📌 Salvas'],['applied','📨 Aplicadas'],['screening','🔎 Triagem'],['technical_test','💻 Teste'],['interview','🗣️ Entrevista'],['offer','🎉 Proposta'],['rejected','❌ Negativa'],['skipped','⏭️ Ignoradas']];
    const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
    let apps=[], mode='kanban', dragId=null;
    $('apiKey').value=localStorage.getItem('lioapply_api_key')||'';
    $('apiKey').onchange=()=>{localStorage.setItem('lioapply_api_key',$('apiKey').value.trim());load();};
    $('fStatus').innerHTML=COLS.map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('');

    async function api(p,o={}){
      const h={'Content-Type':'application/json'}; if($('apiKey').value.trim()) h['x-api-key']=$('apiKey').value.trim();
      const r=await fetch(p,{...o,headers:h}), d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d.message||('HTTP '+r.status)); return d;
    }
    async function load(){
      try{
        const d=await api('/applications?includeEvents=true'); apps=d.applications||[];
        const b=d.summary?.byStatus||{};
        $('kpis').innerHTML=[['Total',d.summary?.total||0],['Aplicadas',b.applied||0],['Em Processo',(b.screening||0)+(b.technical_test||0)+(b.interview||0)],['Propostas',b.offer||0],['Negativas',b.rejected||0]]
          .map(([l,v])=>'<div class="kpi"><small>'+l+'</small><b>'+v+'</b></div>').join('');
        render(); $('msg').textContent='Backend: '+(d.summary?.storageBackend||'ativo')+' • '+apps.length+' vaga(s).';
      }catch(e){$('msg').textContent='⚠️ '+e.message;}
    }
    function render(){
      const q=$('q').value.trim().toLowerCase(), list=apps.filter(a=>!q||(a.title+' '+a.company+' '+(a.notes||'')).toLowerCase().includes(q));
      $('kanbanView').classList.toggle('hide',mode!=='kanban'); $('tableView').classList.toggle('hide',mode==='kanban');
      if(mode==='kanban'){
        $('kanbanView').innerHTML=COLS.map(([st,lb])=>{
          const items=list.filter(a=>a.status===st);
          return '<div class="col" data-st="'+st+'"><div class="col-h"><span>'+lb+'</span><span>'+items.length+'</span></div>'+
            items.map(a=>'<div class="card" draggable="true" data-id="'+a.id+'"><h4>'+esc(a.title)+'</h4><p>'+esc(a.company||'—')+'</p><div class="meta" style="margin-top:6px">'+(a.url?'<a href="'+esc(a.url)+'" target="_blank">Vaga ↗</a>':'<span></span>')+'<button data-ed="'+a.id+'">Editar</button></div></div>').join('')+'</div>';
        }).join('');
      }else{
        $('tbody').innerHTML=list.map(a=>'<tr><td>#'+a.id+'</td><td>'+esc(a.title)+'</td><td>'+esc(a.company)+'</td><td><select data-qs="'+a.id+'">'+COLS.map(([v,l])=>'<option value="'+v+'"'+(a.status===v?' selected':'')+'>'+l+'</option>').join('')+'</select></td><td>'+new Date(a.updatedAt).toLocaleDateString('pt-BR')+'</td><td><button data-ed="'+a.id+'">Editar</button></td></tr>').join('');
      }
    }
    document.body.addEventListener('click',e=>{const id=e.target.getAttribute('data-ed'); if(id) openModal(+id);});
    document.body.addEventListener('change',async e=>{const id=e.target.getAttribute('data-qs'); if(id){await api('/applications/'+id,{method:'PATCH',body:JSON.stringify({status:e.target.value})});load();}});
    $('kanbanView').addEventListener('dragstart',e=>{dragId=+e.target.closest('.card')?.dataset.id||null;});
    $('kanbanView').addEventListener('dragover',e=>e.preventDefault());
    $('kanbanView').addEventListener('drop',async e=>{const st=e.target.closest('.col')?.dataset.st; if(dragId&&st){await api('/applications/'+dragId,{method:'PATCH',body:JSON.stringify({status:st})});load();}});

    function openModal(id){
      const a=apps.find(x=>x.id===id); $('modalBg').classList.remove('hide');
      $('mTitle').textContent=a?'Candidatura #'+a.id:'Nova Candidatura'; $('fId').value=a?a.id:'';
      $('fSent').value=''; $('fSent').classList.toggle('hide',!!a); $('delBtn').classList.toggle('hide',!a);
      $('fTitle').value=a?.title||''; $('fCompany').value=a?.company||''; $('fUrl').value=a?.url||'';
      $('fStatus').value=a?.status||'applied'; $('fNotes').value=a?.notes||'';
      $('tl').classList.toggle('hide',!a?.events?.length);
      $('tl').innerHTML=(a?.events||[]).map(v=>'<li>• ['+esc(v.source)+'] '+esc(v.summary)+'</li>').join('');
    }
    $('q').oninput=render;
    $('viewBtn').onclick=e=>{mode=mode==='kanban'?'table':'kanban';e.target.textContent=mode==='kanban'?'📋 Visão Tabela':'🗂️ Visão Kanban';render();};
    $('newBtn').onclick=()=>openModal(0); $('closeBtn').onclick=()=>$('modalBg').classList.add('hide');
    $('saveBtn').onclick=async()=>{
      const id=$('fId').value, b={title:$('fTitle').value.trim()||undefined,company:$('fCompany').value.trim(),url:$('fUrl').value.trim(),status:$('fStatus').value,notes:$('fNotes').value.trim()};
      if(!id&&$('fSent').value) b.sentJobId=+$('fSent').value;
      try{await api(id?'/applications/'+id:'/applications',{method:id?'PATCH':'POST',body:JSON.stringify(b)});$('modalBg').classList.add('hide');load();}catch(e){alert(e.message);}
    };
    $('delBtn').onclick=async()=>{if(confirm('Excluir?')){await api('/applications/'+$('fId').value,{method:'DELETE'});$('modalBg').classList.add('hide');load();}};
    $('syncBtn').onclick=async()=>{$('msg').textContent='🔄 Sincronizando IMAP...';try{const r=await api('/applications/sync-email',{method:'POST',body:'{}'});await load();$('msg').textContent=r.enabled?'✅ '+r.scannedEmails+' e-mails lidos, '+r.updatesApplied.length+' atualizações.':'ℹ️ Configure EMAIL_ADDRESS e EMAIL_APP_PASSWORD.';}catch(e){$('msg').textContent='⚠️ '+e.message;}};
    load();
  </script>
</body>
</html>`;
