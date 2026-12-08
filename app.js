const $ = id => document.getElementById(id);
let history = [], controller = null;
function add(role, content) {
  const row = document.createElement('article');
  row.className = 'flex gap-3 '+(role==='user'?'justify-end':'justify-start');
  const bubble = document.createElement('div');
  bubble.className = 'max-w-[90%] rounded-2xl p-4 '+(role==='user'?'bg-violet-700':'bg-slate-900 border border-slate-800');
  const label = document.createElement('div'); label.className='text-xs font-semibold mb-2 text-slate-300'; label.textContent=role==='user'?'You':role==='error'?'Error':'Assistant';
  const body = document.createElement('div'); body.className='whitespace-pre-wrap break-words leading-relaxed'; body.textContent=content;
  bubble.append(label,body);
  if(role==='assistant'){const copy=document.createElement('button');copy.className='mt-3 text-xs text-slate-400 hover:text-white';copy.textContent='Copy';copy.onclick=async()=>{try{await navigator.clipboard.writeText(body.textContent);copy.textContent='Copied';}catch{copy.textContent='Copy unavailable';}};bubble.append(copy);}
  row.append(bubble); $('chat').append(row); $('chat').scrollTop=$('chat').scrollHeight; return {row,body};
}
function reset(){history=[];$('chat').replaceChildren();add('assistant','Hello! How can I help you today?');$('status').textContent='';}
reset();
fetch('/config').then(r=>r.json()).then(d=>$('modelLabel').textContent=d.model).catch(()=>{});
$('clear').onclick=()=>{if(!controller)reset();};
$('stop').onclick=()=>controller?.abort();
$('prompt').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('form').requestSubmit();}});
$('form').onsubmit=async e=>{e.preventDefault();const text=$('prompt').value.trim();if(!text||controller)return;controller=new AbortController();$('send').disabled=true;$('clear').disabled=true;$('stop').hidden=false;$('prompt').value='';add('user',text);const pending=add('assistant','Thinking…');$('status').textContent='Waiting for Arena…';const next=[...history,{role:'user',content:text}];try{const r=await fetch('/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:next}),signal:controller.signal});const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed');pending.body.textContent=d.reply;history=[...next,{role:'assistant',content:d.reply}];$('status').textContent='';}catch(err){pending.row.remove();add('error',err.name==='AbortError'?'Request cancelled.':err.message);$('prompt').value=text;$('status').textContent='Message not saved to history.';}finally{controller=null;$('send').disabled=false;$('clear').disabled=false;$('stop').hidden=true;$('prompt').focus();$('chat').scrollTop=$('chat').scrollHeight;}};
