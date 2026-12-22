/** Shared look for the admin pages: the same tokens, header and page tabs. */
export const adminStyles = `@font-face{font-family:Jost;src:url('/fonts/jost-400.woff2') format('woff2');font-weight:400;font-display:swap}
@font-face{font-family:Jost;src:url('/fonts/jost-500.woff2') format('woff2');font-weight:500;font-display:swap}
@font-face{font-family:Jost;src:url('/fonts/jost-600.woff2') format('woff2');font-weight:600;font-display:swap}
@font-face{font-family:Jost;src:url('/fonts/jost-700.woff2') format('woff2');font-weight:700;font-display:swap}
:root{--luna-brown-900:#4a3a24;--luna-brown-700:#7a6241;--luna-brown-300:#b9a489;--luna-brown-100:#ede6dc;--talavera-white:#fff8f5;--barro-tan-50:#f2efe8;--barro-tan:#dcd6cb;--ink-700:#4a3f30;--ink-500:#7a6f5c;--state-danger:#8c3b2a;--state-success:#4b6c3f;--alert-bg:#f4e2dc;--alert-ink:#8c3b2a;--focus-ring:#bb9d4c;--shadow-card:0 4px 14px rgba(33,26,16,.14);--radius-card:16px;--radius-input:8px;--font-sans:'Jost','Futura','Helvetica Neue',sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-family:var(--font-sans);color:var(--luna-brown-900);background:var(--barro-tan-50)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column}
header{height:64px;flex-shrink:0;padding:0 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--luna-brown-700)}
.brand{display:flex;align-items:center;gap:14px}
.brand img{display:block;height:30px;width:auto}
.divider{width:1px;height:26px;background:rgba(255,248,245,.3)}
h1{margin:0;font:600 13px/1 var(--font-sans);letter-spacing:.24em;text-transform:uppercase;color:var(--barro-tan-50)}
.host{display:none;font:500 13px/1 var(--font-sans);color:var(--luna-brown-100)}
.header-end{display:flex;align-items:center;gap:12px}
.signout{min-height:44px;padding:0 14px;border:1.5px solid rgba(255,248,245,.45);border-radius:999px;background:transparent;color:var(--talavera-white);font:600 12px/1 var(--font-sans);letter-spacing:.12em;text-transform:uppercase;cursor:pointer}
.signout:hover:not(:disabled){background:rgba(255,248,245,.12)}
details.enroll{border-top:1px solid var(--luna-brown-100);padding-top:14px}
details.enroll summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font:600 14px/1.3 var(--font-sans);color:var(--luna-brown-900)}
.enroll-form{display:flex;flex-direction:column;gap:12px;margin-top:10px}
.setup-code{font:700 22px/1.2 var(--font-mono);letter-spacing:.12em;text-transform:uppercase;text-align:center}
main{flex-grow:1;padding:24px 16px 32px}
.column{max-width:560px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.card{padding:20px;border-radius:var(--radius-card);background:var(--talavera-white);box-shadow:var(--shadow-card);display:flex;flex-direction:column;gap:16px}
.top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.badge{display:inline-flex;align-items:center;padding:4px 12px;border-radius:999px;font:600 12px/1.4 var(--font-sans);letter-spacing:.13em;text-transform:uppercase;background:var(--luna-brown-100);color:var(--luna-brown-900)}
.badge.active{background:var(--state-success);color:var(--talavera-white)}
.badge.unavailable{background:var(--state-danger);color:var(--talavera-white)}
.badge.busy{background:var(--luna-brown-700);color:var(--barro-tan-50)}
.status{display:flex;flex-direction:column;gap:6px}
h2{margin:0;color:var(--luna-brown-900)}
.status h2{font:700 26px/1.2 var(--font-sans);letter-spacing:-.015em}
p{margin:0}
.detail{font:400 15px/1.55 var(--font-sans)}
.small{font:400 13px/1.5 var(--font-sans);color:var(--ink-500)}
.actions{display:flex;flex-wrap:wrap;gap:10px}
.actions>*{flex:1 1 220px;min-width:0}
.row{display:flex;flex-wrap:wrap;gap:8px}
button{min-height:44px;padding:0 20px;border:2px solid transparent;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;gap:6px;font:600 12px/1 var(--font-sans);letter-spacing:.13em;text-transform:uppercase;cursor:pointer;background:transparent;color:var(--luna-brown-900)}
button:focus-visible{outline:3px solid var(--focus-ring);outline-offset:2px}
button:disabled{opacity:.45;cursor:default}
button.primary{background:var(--luna-brown-700);color:var(--barro-tan-50)}
button.primary:hover:not(:disabled){background:var(--luna-brown-900)}
button.secondary{border-color:var(--luna-brown-700)}
button.secondary:hover:not(:disabled),button.ghost:hover:not(:disabled){background:var(--luna-brown-100)}
button.danger{border-color:var(--state-danger);color:var(--state-danger)}
button.danger-solid{background:var(--state-danger);color:var(--talavera-white)}
button.large{min-height:52px;font-size:14px}
button.link{padding:0 10px;font-size:13px;letter-spacing:0;text-transform:none}
.eyebrow{font:600 12px/1.4 var(--font-sans);letter-spacing:.26em;text-transform:uppercase;color:var(--ink-500)}
.code-box{padding:18px 12px;border-radius:var(--radius-input);border:2px dashed var(--luna-brown-300);background:var(--barro-tan-50);display:flex;justify-content:center}
.code{font:700 34px/1.1 var(--font-mono);letter-spacing:.12em;color:var(--luna-brown-900);overflow-wrap:anywhere;text-align:center}
.code .dash{color:var(--luna-brown-300);padding:0 4px}
.expiry{font:500 15px/1.5 var(--font-sans);color:var(--luna-brown-900)}
.body{font:400 14px/1.55 var(--font-sans)}
.note{padding:10px 12px;border-radius:var(--radius-input);display:flex;gap:10px;align-items:flex-start;font:500 14px/1.5 var(--font-sans);background:var(--luna-brown-100);color:var(--luna-brown-900)}
.note svg,.footnote svg,.alert-title svg{flex-shrink:0;margin-top:1px}
.note.failed{background:var(--alert-bg);border:1.5px solid var(--state-danger);color:var(--alert-ink)}
.note.failed svg{color:var(--state-danger)}
.notice{padding:14px 16px;border-radius:var(--radius-card);font-size:15px}
.alert{padding:18px;border-radius:var(--radius-card);background:var(--alert-bg);border:1.5px solid var(--state-danger);display:flex;flex-direction:column;gap:12px;color:var(--alert-ink)}
.alert-title{display:flex;gap:10px;align-items:center;font:700 17px/1.3 var(--font-sans);color:var(--alert-ink)}
.alert-title svg{color:var(--state-danger)}
.alert button{align-self:flex-start}
.footnote{margin:4px 4px 0;display:flex;gap:8px;align-items:flex-start;font:400 13px/1.55 var(--font-sans);color:var(--ink-500)}
.footnote svg{margin-top:3px}
dialog{width:calc(100% - 32px);max-width:420px;border:0;border-radius:var(--radius-card);padding:24px;background:var(--talavera-white);color:var(--ink-700);box-shadow:var(--shadow-card)}
dialog::backdrop{background:rgba(18,16,12,.45)}
dialog h2{font:700 22px/1.25 var(--font-sans)}
dialog form{display:flex;flex-direction:column;gap:14px}
dialog .detail{margin:0}
.devices{padding:10px 12px;border-radius:var(--radius-input);background:var(--barro-tan);font:600 14px/1.45 var(--font-sans)}
dialog .row{justify-content:flex-end;margin-top:4px}
.mint{display:flex;flex-direction:column;gap:10px}
.mint label{font:600 15px/1.45 var(--font-sans);color:var(--luna-brown-900)}
.mint-row{display:flex;gap:10px;align-items:stretch}
.count{width:88px;min-height:52px;flex-shrink:0;border:2px solid var(--luna-brown-300);border-radius:var(--radius-input);background:var(--barro-tan-50);color:var(--luna-brown-900);text-align:center;font:700 26px/1 var(--font-sans)}
.count:focus-visible{outline:3px solid var(--focus-ring);outline-offset:2px;border-color:var(--luna-brown-700)}
.mint-row button{flex:1 1 auto;min-width:0}
.print-option{display:flex;align-items:center;gap:12px;min-height:44px;font:600 15px/1.45 var(--font-sans);color:var(--luna-brown-900)}
.print-option input{width:24px;height:24px;flex-shrink:0;margin:0;accent-color:var(--luna-brown-700)}
.print-option input:focus-visible{outline:3px solid var(--focus-ring);outline-offset:2px}
.codes,.items{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.minted{display:flex;flex-direction:column;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--luna-brown-100)}
.minted:last-child{padding-bottom:0;border-bottom:0}
.minted-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.item{padding:12px 14px;border-radius:var(--radius-input);background:var(--barro-tan-50);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.who{display:flex;flex-direction:column;gap:2px;min-width:0}
.who .name{font:600 15px/1.4 var(--font-sans);color:var(--luna-brown-900);overflow-wrap:anywhere}
#everyone{align-self:flex-start}
[hidden]{display:none!important}
@media (min-width:640px){.host{display:inline}}
.tabs{display:flex;gap:4px;padding:0 12px;background:var(--luna-brown-900)}
.tabs a{min-height:44px;padding:0 16px;display:inline-flex;align-items:center;border-bottom:3px solid transparent;font:600 12px/1 var(--font-sans);letter-spacing:.13em;text-transform:uppercase;text-decoration:none;color:var(--luna-brown-100)}
.tabs a[aria-current=page]{border-bottom-color:var(--barro-tan-50);color:var(--talavera-white)}
.tabs a:hover{color:var(--talavera-white)}
.tabs a:focus-visible{outline:3px solid var(--focus-ring);outline-offset:-3px}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field label{font:600 15px/1.45 var(--font-sans);color:var(--luna-brown-900)}
.field input,.field select,.field textarea{width:100%;min-height:48px;padding:10px 12px;border:2px solid var(--luna-brown-300);border-radius:var(--radius-input);background:var(--barro-tan-50);color:var(--luna-brown-900);font:500 16px/1.4 var(--font-sans)}
.field textarea{min-height:76px;resize:vertical}
.field input:focus-visible,.field select:focus-visible,.field textarea:focus-visible{outline:3px solid var(--focus-ring);outline-offset:2px;border-color:var(--luna-brown-700)}
.add{display:flex;flex-direction:column;gap:14px}
.choice-buttons{display:flex;gap:6px;flex-wrap:wrap}
button.icon{min-width:44px;padding:0 12px;font-size:16px;letter-spacing:0}
.desc{font:400 13px/1.5 var(--font-sans);color:var(--ink-500);overflow-wrap:anywhere}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px}
.metric{padding:12px;border-radius:var(--radius-input);background:var(--barro-tan-50);display:flex;flex-direction:column;gap:2px}
.metric-value{font:700 22px/1.15 var(--font-mono);color:var(--luna-brown-900)}
.metric-label{font:600 11px/1.3 var(--font-sans);letter-spacing:.12em;text-transform:uppercase;color:var(--ink-500)}
.note.warning{background:var(--sol-yellow-100);border-color:var(--sol-yellow-500);color:var(--luna-brown-900)}
.hw-list{display:flex;flex-wrap:wrap;gap:6px}
.hw-chip{padding:4px 10px;border-radius:var(--radius-pill);background:var(--barro-tan-50);border:1px solid var(--luna-brown-300);font:600 12px/1.3 var(--font-sans);color:var(--luna-brown-900)}
.hw-chip.warn{background:var(--sol-yellow-100);border-color:var(--sol-yellow-500);color:var(--sol-yellow-700)}
.hw-chip.bad{background:var(--state-danger-tint);border-color:var(--state-danger);color:var(--state-danger)}
`;

const pages = [
  { href: '/', label: 'Access codes' },
  { href: '/menu', label: 'Menu' },
  { href: '/station', label: 'Station' },
] as const;

/** One admin page; `body` and `script` are trusted markup built by this service. */
export function adminDocument({
  nonce,
  host,
  title,
  body,
  script,
}: {
  nonce: string;
  host: string;
  title: (typeof pages)[number]['label'];
  body: string;
  script: string;
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · Order Pad</title>
<style nonce="${nonce}">
${adminStyles}</style>
</head>
<body>
<header>
<span class="brand"><img src="/logo-white.png" alt="Madres Taco Shop" width="88" height="30"><span class="divider" aria-hidden="true"></span><h1>${title}</h1></span>
<span class="header-end"><span class="host">${host}</span><button id="admin-signout" class="signout" type="button">Sign out</button></span>
</header>
<nav class="tabs" aria-label="Admin pages">${pages
    .map(
      (page) =>
        `<a href="${page.href}"${page.label === title ? ' aria-current="page"' : ''}>${page.label}</a>`,
    )
    .join('')}</nav>
${body}<script nonce="${nonce}">
document.getElementById('admin-signout')?.addEventListener('click',async(e)=>{const btn=e.currentTarget;btn.disabled=true;try{await fetch('/api/admin/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});}finally{location.reload();}});
${script}</script>
</body>
</html>
`;
}

/** Passkey sign-in and CLI-code device enrollment page for the admin origin. */
export function adminLoginPage({
  nonce,
  host,
  hasPasskeys,
}: {
  nonce: string;
  host: string;
  hasPasskeys: boolean;
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Admin sign-in · Order Pad</title>
<style nonce="${nonce}">
${adminStyles}</style>
</head>
<body>
<header>
<span class="brand"><img src="/logo-white.png" alt="Madres Taco Shop" width="88" height="30"><span class="divider" aria-hidden="true"></span><h1>Station admin</h1></span>
<span class="host">${host}</span>
</header>
<main><div class="column">
<section id="error" class="alert" role="alert" hidden><p id="error-text" class="body"></p></section>
<section class="card">
<div class="status">
<h2>Sign in with passkey</h2>
<p class="detail">${
    hasPasskeys
      ? 'Use Face ID, Touch ID or your device passkey to manage access codes, the menu and station controls.'
      : 'No admin passkey is registered on this station yet. Mint a one-time setup code on the station terminal with <code>admin-enroll</code> and register this device below.'
  }</p>
</div>
${
  hasPasskeys
    ? '<button id="passkey-signin" class="primary large" type="button">Sign in with passkey</button>'
    : ''
}
<details class="enroll"${hasPasskeys ? '' : ' open'}>
<summary>Register this device</summary>
<form id="enroll-form" class="enroll-form" novalidate>
<p class="small">Run <code>sudo madres-order-pad-access admin-enroll "My Phone"</code> on the station, then enter the 10-character setup code below.</p>
<div class="field"><label for="setup-code">Setup code</label><input id="setup-code" class="setup-code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="20" placeholder="XXXXX-XXXXX" required></div>
<div class="field"><label for="device-label">Device name (optional)</label><input id="device-label" maxlength="80" placeholder="e.g. Brian’s iPhone"></div>
<button id="enroll-btn" class="secondary large" type="submit">Register passkey</button>
</form>
</details>
</section>
</div></main>
<script nonce="${nonce}">
const ALPHABET='23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const errBox=document.getElementById('error');
const errText=document.getElementById('error-text');
const showErr=(msg)=>{errText.textContent=msg;errBox.hidden=!msg;};
const toB64u=(buf)=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
const fromB64u=(str)=>{const pad='='.repeat((4-str.length%4)%4);const bin=atob((str+pad).replace(/-/g,'+').replace(/_/g,'/'));const out=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out.buffer;};
async function post(path,body){
  const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw new Error(data.error||'Request failed.');
  return data;
}
const signBtn=document.getElementById('passkey-signin');
signBtn?.addEventListener('click',async()=>{
  showErr('');
  if(!window.PublicKeyCredential){showErr('This browser does not support passkeys.');return;}
  signBtn.disabled=true;
  try{
    const opts=await post('/api/admin/auth/login/options',{});
    const cred=await navigator.credentials.get({publicKey:{
      challenge:fromB64u(opts.challenge),
      rpId:opts.rpId,
      userVerification:'required',
      allowCredentials:opts.allowCredentials.map((c)=>({type:'public-key',id:fromB64u(c.id),transports:c.transports}))
    }});
    if(!cred)throw new Error('Passkey sign-in was cancelled.');
    await post('/api/admin/auth/login/verify',{
      challengeId:opts.challengeId,
      credentialId:cred.id,
      clientDataJSON:toB64u(cred.response.clientDataJSON),
      authenticatorData:toB64u(cred.response.authenticatorData),
      signature:toB64u(cred.response.signature)
    });
    location.reload();
  }catch(e){showErr(e?.message||'Passkey sign-in failed.');signBtn.disabled=false;}
});
const codeInput=document.getElementById('setup-code');
codeInput?.addEventListener('input',()=>{
  const clean=[...codeInput.value.toUpperCase()].filter((c)=>ALPHABET.includes(c)).join('').slice(0,10);
  codeInput.value=clean.length>5?clean.slice(0,5)+'-'+clean.slice(5):clean;
});
const enrollForm=document.getElementById('enroll-form');
const enrollBtn=document.getElementById('enroll-btn');
const labelInput=document.getElementById('device-label');
enrollForm?.addEventListener('submit',async(e)=>{
  e.preventDefault();
  showErr('');
  if(!window.PublicKeyCredential){showErr('This browser does not support passkeys.');return;}
  enrollBtn.disabled=true;
  try{
    const opts=await post('/api/admin/auth/enroll/options',{code:codeInput.value});
    const cred=await navigator.credentials.create({publicKey:{
      challenge:fromB64u(opts.challenge),
      rp:opts.rp,
      user:{id:fromB64u(opts.user.id),name:opts.user.name,displayName:opts.user.displayName},
      pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],
      authenticatorSelection:{residentKey:'preferred',userVerification:'required'},
      excludeCredentials:opts.excludeCredentials.map((c)=>({type:'public-key',id:fromB64u(c.id),transports:c.transports})),
      attestation:'none'
    }});
    if(!cred)throw new Error('Passkey registration was cancelled.');
    await post('/api/admin/auth/enroll/verify',{
      challengeId:opts.challengeId,
      id:cred.id,
      clientDataJSON:toB64u(cred.response.clientDataJSON),
      attestationObject:toB64u(cred.response.attestationObject),
      transports:typeof cred.response.getTransports==='function'?cred.response.getTransports():[],
      label:labelInput.value.trim()||opts.label
    });
    location.reload();
  }catch(e){showErr(e?.message||'Passkey registration failed.');enrollBtn.disabled=false;}
});
</script>
</body>
</html>
`;
}
