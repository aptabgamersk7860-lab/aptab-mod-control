let adminToken = '';
const $ = id => document.getElementById(id);
function authHeaders(){return {'Content-Type':'application/json','Authorization':'Bearer '+adminToken};}
async function apiState(){const r=await fetch('/api/state');if(!r.ok)throw Error('API unavailable');return r.json();}
function render(s){
 $('globalText').textContent=s.globalEnabled?'GLOBAL ON':'GLOBAL OFF';
 $('globalText').style.color=s.globalEnabled?'#9fe6bd':'#ff9baf';
 $('globalBtn').textContent=s.globalEnabled?'Turn global OFF':'Turn global ON';
 $('globalBtn').disabled=!adminToken;
 $('updated').textContent='Last updated: '+new Date(s.updatedAt).toLocaleString();
 $('players').textContent=s.clients.filter(c=>c.online).length;
 $('modsCount').textContent=s.mods.length;
 $('ready').textContent=s.mods.filter(m=>m.integrationStatus==='ready').length;
 $('modList').innerHTML=s.mods.map(m=>`<div class="modrow"><div><b>${escapeHtml(m.name)}</b><small>${escapeHtml(m.id)} · ${escapeHtml(m.version)} · ${escapeHtml(m.minecraft)}</small><br><small>${escapeHtml(m.note||'')}</small></div><span class="tag warn">${escapeHtml(m.integrationStatus)}</span></div>`).join('')||'No mods registered.';
 $('clientList').innerHTML=s.clients.length?s.clients.map(c=>`<div class="clientrow"><div><b>${escapeHtml(c.username||'Unknown')}</b><small>${escapeHtml(c.minecraft||'Unknown')} · ${c.adapterReady?'adapter ready':'adapter pending'}</small></div><span class="tag">${c.online?'ONLINE':'OFFLINE'}</span></div>`).join(''):'No clients connected yet.';
}
function escapeHtml(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function refresh(){try{render(await apiState());$('connection').textContent='Server connected';}catch{$('connection').textContent='Server unavailable';}}
$('saveToken').onclick=()=>{adminToken=$('token').value.trim();$('authMsg').textContent=adminToken?'Token stored in this tab.':'Enter a token.';$('globalBtn').disabled=!adminToken;};
$('globalBtn').onclick=async()=>{if(!adminToken)return;const current=await apiState();const r=await fetch('/api/admin/global',{method:'POST',headers:authHeaders(),body:JSON.stringify({enabled:!current.globalEnabled})});if(!r.ok){$('authMsg').textContent='Admin authorization failed.';return;}render((await r.json()).state);};
refresh();setInterval(refresh,5000);
try{const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');ws.onopen=()=>$('connection').textContent='Live connection';ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='state')render(m.state);};ws.onclose=()=>{$('connection').textContent='Reconnecting…';};}catch{}