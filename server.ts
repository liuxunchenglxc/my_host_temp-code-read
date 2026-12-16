export { };

/**
 * Deno-native, read-only project source server.
 *
 * Endpoints (all under /code):
 *   POST /code/token       Create a temporary, project-scoped read token (admin only)
 *   POST /code/revoke      Revoke a temporary token (admin only)
 *   GET  /code/            Admin UI (browser) or shared project list (JSON)
 *   GET  /code/_admin/*    Admin-only project and token management APIs
 *   GET  /code/:project    Recursive project manifest
 *   GET  /code/:project/:path  Read one UTF-8 text file
 *
 * Authentication:
 *   - CODE_TOKEN is the long-lived admin token, supplied through the environment.
 *   - Temporary read tokens are returned by POST /code/token and passed as ?token=...
 *   - Authorization: Bearer ... is also accepted and preferred over query tokens.
 *
 * Temporary tokens are held in memory and are invalidated when this process restarts.
 */

const BASE_PATH = "/code";
const MiB = 1024 * 1024;
const MAX_FILE_BYTES = 8 * MiB;
const MAX_MANIFEST_FILES = 10_000;
const MAX_MANIFEST_DIRECTORIES = 5_000;
const MAX_DIRECTORY_DEPTH = 24;
const MAX_ACTIVE_TOKENS = 256;
const MAX_CONCURRENT_REQUESTS = 8;
const MIN_TOKEN_TTL_SECONDS = 60;
const MAX_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_ADMIN_BODY_BYTES = 16 * 1024;

const UI_HTML = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Project Code Reader</title>
<style nonce="__NONCE__">
:root{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#e7eaf0;background:#101318;font-synthesis:none;text-rendering:optimizeLegibility;--panel:#191e26;--line:#303744;--muted:#9aa4b2;--accent:#83b7ff;--good:#8ad6a7;--bad:#ff9e9e}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(ellipse at top,#1b2635 0,#101318 55%)}.wrap{max-width:1080px;margin:0 auto;padding:42px 22px 72px}header{margin-bottom:28px}.eyebrow{font-size:11px;letter-spacing:.16em;color:var(--accent);font-weight:700}h1{font-size:clamp(27px,5vw,40px);letter-spacing:-.04em;margin:8px 0}h2{font-size:18px;margin:0 0 16px}.sub,.muted{color:var(--muted)}.sub{font-size:14px}.panel{background:color-mix(in srgb,var(--panel) 94%,transparent);border:1px solid var(--line);border-radius:14px;padding:22px;margin:16px 0;box-shadow:0 12px 34px #0002}.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.between{justify-content:space-between}.field{display:flex;flex-direction:column;gap:7px;min-width:0;flex:1}label,.label{font-size:13px;color:#c4ccd7}input,select,button{font:inherit}input[type=text],input[type=password],select{background:#10151c;color:#e7eaf0;border:1px solid #3b4655;border-radius:8px;padding:11px 12px;min-height:42px;width:100%}button,.button{border:1px solid #466488;background:#23466f;color:#fff;border-radius:8px;padding:10px 14px;cursor:pointer;font-weight:650;min-height:40px}button:hover{filter:brightness(1.14)}button:disabled{opacity:.45;cursor:not-allowed}.secondary{background:#252c36;border-color:#414b59}.danger{background:#542c32;border-color:#75444b}.small{font-size:12px;padding:6px 10px;min-height:32px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}.projects{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin:12px 0}.project-choice{display:flex;align-items:center;gap:9px;padding:10px;border:1px solid var(--line);border-radius:8px;background:#131922}.project-choice input{accent-color:#83b7ff}.status{font-size:13px;margin-top:12px;color:var(--muted);min-height:18px}.status.good{color:var(--good)}.status.bad{color:var(--bad)}.hidden{display:none!important}.share{border:1px solid var(--line);border-radius:9px;padding:13px;margin:10px 0;background:#131922}.url{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere;color:#b9d6ff;margin:7px 0}.table{width:100%;border-collapse:collapse;font-size:13px}.table th,.table td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}.table th{color:var(--muted);font-weight:600}.viewer-layout{display:grid;grid-template-columns:minmax(230px,300px) 1fr;gap:16px}.file-list{max-height:62vh;overflow:auto}.file-button{display:block;text-align:left;width:100%;background:transparent;border:0;border-radius:6px;color:#c9d6e7;padding:8px;font:12px ui-monospace,monospace;overflow-wrap:anywhere}.file-button:hover,.file-button.active{background:#293648}.codebox{background:#0b0e13;border:1px solid var(--line);border-radius:9px;padding:16px;overflow:auto;max-height:65vh;white-space:pre;font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;color:#dbe6f3}.empty{padding:22px;text-align:center;color:var(--muted);font-size:13px}.tiny{font-size:12px}.mt16{margin-top:16px}.mt10{margin-top:10px}.footer{font-size:12px;margin-top:28px}.pill{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:3px 8px;font-size:11px;color:var(--muted)}@media(max-width:720px){.wrap{padding:28px 14px 50px}.viewer-layout{grid-template-columns:1fr}.file-list{max-height:260px}.panel{padding:16px}}
</style>
</head>
<body>
<div class="wrap">
<header><div class="eyebrow">PERSONAL DEVELOPER TOOL</div><h1>Project Code Reader</h1><div class="sub">临时授权 · 项目隔离 · 只读源码访问</div></header>
<section id="login" class="panel">
<h2>管理员登录</h2><p class="sub">输入服务器环境变量 CODE_TOKEN。主 Token 仅保存在当前页面内存中，不会写入 URL 或浏览器存储。</p>
<div class="row"><div class="field"><label for="admin-key">管理员 Token</label><input id="admin-key" type="password" autocomplete="off" placeholder="粘贴 CODE_TOKEN"></div><button id="connect">连接</button></div><div id="login-status" class="status"></div>
</section>
<section id="admin" class="hidden">
<div class="panel">
<div class="row between"><h2>创建临时分享</h2><button id="disconnect" class="secondary small">退出</button></div>
<div class="label">选择项目（API 名称可与实际目录名不同）</div><div id="project-choices" class="projects"><div class="empty">连接后加载项目列表</div></div>
<div class="grid">
<div class="field"><label for="ttl">有效期</label><select id="ttl"><option value="600">10 分钟</option><option value="3600" selected>1 小时</option><option value="21600">6 小时</option><option value="86400">24 小时</option><option value="604800">7 天</option></select></div>
<div class="field"><label for="share-label">备注（可选）</label><input id="share-label" type="text" maxlength="80" placeholder="例如：地图项目代码分析"></div>
</div>
<div class="row mt16"><button id="create" disabled>生成只读分享链接</button><span class="muted tiny">临时 Token 仅能读取所选项目</span></div><div id="create-status" class="status"></div><div id="new-share"></div>
</div>
<div class="panel"><div class="row between"><h2>活动中的临时授权</h2><button id="refresh-tokens" class="secondary small">刷新</button></div><div id="tokens"><div class="empty">尚未加载</div></div></div>
</section>
<section id="viewer" class="hidden">
<div class="panel"><div class="row between"><div><h2>共享项目浏览器</h2><div id="viewer-meta" class="sub">正在验证分享凭证…</div></div><span class="pill">READ ONLY</span></div>
<div class="viewer-layout"><div><label for="viewer-project">项目</label><select id="viewer-project"></select><div id="file-list" class="file-list mt10"><div class="empty">正在读取文件清单…</div></div></div>
<div><div class="row between"><div id="current-file" class="muted tiny">选择左侧文件查看内容</div><button id="copy-code" class="secondary small" disabled>复制源码</button></div><pre id="source" class="codebox mt10">尚未选择文件</pre></div></div><div id="viewer-status" class="status"></div></div>
</section>
<footer class="sub footer">Deno native · No external assets · Temporary tokens expire automatically</footer>
</div>
<script nonce="__NONCE__">
(function(){
  'use strict';
  var $=function(id){return document.getElementById(id)};
  var base='/code',adminKey='',viewerToken=new URLSearchParams(location.search).get('token'),preferredProject=new URLSearchParams(location.search).get('project')||'';
  var currentSource='';
  function status(id,message,kind){var el=$(id);el.textContent=message||'';el.className='status'+(kind?' '+kind:'');}
  function api(path,options){options=options||{};options.cache='no-store';options.headers=options.headers||{};return fetch(base+path,options).then(function(response){return response.text().then(function(body){var data;try{data=body?JSON.parse(body):{};}catch(_){data=body;}if(!response.ok){var msg=data&&data.error?data.error:(typeof data==='string'?data:'HTTP '+response.status);throw new Error(msg);}return data;});});}
  function adminOptions(method,body){return {method:method||'GET',headers:{'Authorization':'Bearer '+adminKey,'Accept':'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined};}
  function addText(parent,tag,text,className){var el=document.createElement(tag);el.textContent=text;if(className)el.className=className;parent.appendChild(el);return el;}
  function copyText(value,button){if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(value).then(function(){var old=button.textContent;button.textContent='已复制';setTimeout(function(){button.textContent=old;},1200);}).catch(function(){window.prompt('复制以下内容：',value);});}else{window.prompt('复制以下内容：',value);}}
  function showAdmin(){ $('login').classList.add('hidden');$('viewer').classList.add('hidden');$('admin').classList.remove('hidden'); }
  function renderProjects(projects){var host=$('project-choices');host.textContent='';projects.forEach(function(project){var label=document.createElement('label');label.className='project-choice';var input=document.createElement('input');input.type='checkbox';input.value=project.name;input.addEventListener('change',updateCreateButton);label.appendChild(input);var text=document.createElement('span');text.textContent=project.name+(project.directory&&project.directory!==project.name?'  ←  '+project.directory:'');label.appendChild(text);host.appendChild(label);});if(!projects.length)addText(host,'div','CODE_ROOT 下没有可分享的项目目录','empty');updateCreateButton();}
  function selectedProjects(){return Array.prototype.slice.call($('project-choices').querySelectorAll('input[type=checkbox]:checked')).map(function(input){return input.value;});}
  function updateCreateButton(){$('create').disabled=selectedProjects().length===0;}
  function connect(){adminKey=$('admin-key').value.trim();if(!adminKey){status('login-status','请输入管理员 Token。','bad');return;}status('login-status','正在验证…');api('/_admin/projects',adminOptions('GET')).then(function(data){showAdmin();renderProjects(data.projects||[]);status('login-status','连接成功。','good');return loadTokens();}).catch(function(error){adminKey='';status('login-status',error.message,'bad');});}
  function loadTokens(){return api('/_admin/tokens',adminOptions('GET')).then(function(data){var host=$('tokens');host.textContent='';var list=data.tokens||[];if(!list.length){addText(host,'div','当前没有活动中的临时授权。','empty');return;}var table=document.createElement('table');table.className='table';var thead=document.createElement('thead'),tr=document.createElement('tr');['备注 / 项目','过期时间','操作'].forEach(function(value){addText(tr,'th',value);});thead.appendChild(tr);table.appendChild(thead);var tbody=document.createElement('tbody');list.forEach(function(item){var row=document.createElement('tr'),info=document.createElement('td');addText(info,'strong',item.label||'未命名');addText(info,'div',(item.projects||[]).join(', '),'muted');row.appendChild(info);var expiry=document.createElement('td');expiry.textContent=new Date(item.expires_at).toLocaleString();row.appendChild(expiry);var action=document.createElement('td'),btn=addText(action,'button','撤销','danger small');btn.type='button';btn.addEventListener('click',function(){revoke(item.id,btn);});row.appendChild(action);tbody.appendChild(row);});table.appendChild(tbody);host.appendChild(table);}).catch(function(error){$('tokens').textContent='';addText($('tokens'),'div',error.message,'status bad');});}
  function revoke(id,button){if(!window.confirm('确定撤销这条临时授权？'))return;button.disabled=true;api('/revoke',{...adminOptions('POST',{id:id})}).then(function(){loadTokens();}).catch(function(error){button.disabled=false;window.alert(error.message);});}
function createShare() {
  var projects = selectedProjects();
  if (!projects.length) return;

  var body = {
    projects: projects,
    expires_in: Number($('ttl').value),
    label: $('share-label').value.trim()
  };

  $('create').disabled = true;
  status('create-status', '正在生成临时凭证…');
  $('new-share').textContent = '';

  api('/token', adminOptions('POST', body))
    .then(function(data) {
      status(
        'create-status',
        '临时凭证已生成，正在整理项目读取链接…',
        'good'
      );

      var host = $('new-share');

      projects.forEach(function(project) {
        var readerUrl = data.project_urls[project];

        // 1. Reader API documentation URL.
        var reader = new URL(readerUrl, location.href);

        // 2. Derive the project manifest URL by removing /_reader-api.
        var manifestPath = reader.pathname.replace(
          /\/_reader-api\/?$/,
          ''
        );

        var manifest = new URL(
          manifestPath + reader.search,
          reader.origin
        );

        // Create project card.
        var box = document.createElement('div');
        box.className = 'share';

        addText(box, 'strong', project);

        addText(
          box,
          'div',
          '正在读取文件清单并生成全部源码 URL…',
          'muted tiny'
        );

        var actions = document.createElement('div');
        actions.className = 'row';

        var btn = addText(
          actions,
          'button',
          '正在整理链接…',
          'secondary small'
        );

        btn.type = 'button';
        btn.disabled = true;

        // Keep the browser viewer link.
        var browserLink = document.createElement('a');
        browserLink.href = data.browser_urls[project];
        browserLink.target = '_blank';
        browserLink.rel = 'noreferrer';
        browserLink.className = 'sub tiny';
        browserLink.textContent = '打开网页文件浏览器';

        actions.appendChild(browserLink);
        box.appendChild(actions);
        host.appendChild(box);

        // 3. Fetch the actual project manifest.
        fetch(manifest.href, {
          cache: 'no-store',
          headers: {
            'Accept': 'application/json'
          }
        })
          .then(function(response) {
            return response.text().then(function(text) {
              var result;

              try {
                result = text ? JSON.parse(text) : {};
              } catch (_) {
                result = text;
              }

              if (!response.ok) {
                var message = result && result.error
                  ? result.error
                  : 'HTTP ' + response.status;

                throw new Error(message);
              }

              return result;
            });
          })
          .then(function(manifestData) {
            if (!Array.isArray(manifestData.files)) {
              throw new Error(
                'Invalid project manifest: files array not found.'
              );
            }

            var files = manifestData.files;

            // Absolute URL prefix for source files.
            var sourceBase =
              manifest.origin +
              manifest.pathname.replace(/\/$/, '') +
              '/';

            // Construct the complete URL export.
            var lines = [
              'Project: ' + project,
              '',
              '========================================',
              '1. _reader-api (API Documentation)',
              '========================================',
              reader.href,
              '',
              '========================================',
              '2. Project manifest (File List)',
              '========================================',
              manifest.href,
              '',
              '========================================',
              '3. Source file URLs (' + files.length + ')',
              '========================================',
              ''
            ];

            files.forEach(function(file, index) {
              var encodedPath = file.path
                .split('/')
                .map(encodeURIComponent)
                .join('/');

              var fileUrl =
                sourceBase +
                encodedPath +
                manifest.search;

              lines.push(
                (index + 1) + '. ' +
                file.path +
                ' (' + file.size + ' bytes)'
              );

              lines.push(fileUrl);
              lines.push('');
            });

            var bundle = lines.join('\n');

            // Enable copying after all URLs have been generated.
            btn.disabled = false;
            btn.textContent = '复制读取链接';

            btn.addEventListener('click', function() {
              copyText(bundle, btn);
            });

            // Update project card status.
            var info = box.querySelector('.muted');
            if (info) {
              info.textContent =
                files.length + ' 个源码文件 URL 已生成';
            }
          })
          .catch(function(error) {
            btn.disabled = true;
            btn.textContent = '链接生成失败';

            var info = box.querySelector('.muted');
            if (info) {
              info.textContent =
                '读取文件清单失败：' + error.message;
              info.className = 'status bad';
            }
          });
      });

      loadTokens();
    })
    .catch(function(error) {
      status('create-status', error.message, 'bad');
    })
    .finally(updateCreateButton);
}
  function disconnect(){adminKey='';$('admin-key').value='';$('admin').classList.add('hidden');$('login').classList.remove('hidden');status('login-status','已退出。');}
  function viewerApi(path){return api(path+(path.indexOf('?')>=0?'&':'?')+'token='+encodeURIComponent(viewerToken),{headers:{'Accept':'application/json'}});}
  function loadViewer(){ $('login').classList.add('hidden');$('admin').classList.add('hidden');$('viewer').classList.remove('hidden');viewerApi('/').then(function(data){var projects=data.projects||[];$('viewer-meta').textContent='授权有效 · 到期时间：'+new Date(data.expires_at).toLocaleString();var select=$('viewer-project');select.textContent='';projects.forEach(function(project){var option=document.createElement('option');option.value=project.name;option.textContent=project.name;select.appendChild(option);});if(!projects.length){$('file-list').textContent='此 Token 没有可访问的项目。';return;}if(preferredProject&&projects.some(function(p){return p.name===preferredProject;}))select.value=preferredProject;select.addEventListener('change',function(){loadManifest(select.value);});loadManifest(select.value);}).catch(function(error){$('viewer-meta').textContent='无法验证分享凭证';status('viewer-status',error.message,'bad');});}
  function loadManifest(project){$('file-list').textContent='正在读取清单…';$('source').textContent='选择左侧文件查看内容';$('current-file').textContent='选择左侧文件查看内容';$('copy-code').disabled=true;viewerApi('/'+encodeURIComponent(project)).then(function(data){var host=$('file-list');host.textContent='';addText(host,'div',data.file_count+' 个文件 · '+data.directory_count+' 个目录','muted');(data.files||[]).forEach(function(file){var btn=addText(host,'button',file.path,'file-button');btn.type='button';btn.title=file.size+' bytes';btn.addEventListener('click',function(){Array.prototype.forEach.call(host.querySelectorAll('.file-button'),function(item){item.classList.remove('active');});btn.classList.add('active');loadFile(project,file.path);});});if(!data.files||!data.files.length)addText(host,'div','项目中没有可读取的文件。','empty');status('viewer-status','清单读取成功。','good');}).catch(function(error){$('file-list').textContent='';addText($('file-list'),'div',error.message,'empty');status('viewer-status',error.message,'bad');});}
  function loadFile(project,path){$('source').textContent='正在读取…';$('current-file').textContent=project+'/'+path;var encoded=path.split('/').map(encodeURIComponent).join('/');fetch(base+'/'+encodeURIComponent(project)+'/'+encoded+'?token='+encodeURIComponent(viewerToken),{cache:'no-store'}).then(function(response){return response.text().then(function(text){if(!response.ok){var message;try{message=JSON.parse(text).error;}catch(_){message=text;}throw new Error(message||('HTTP '+response.status));}return text;});}).then(function(text){currentSource=text;$('source').textContent=text;$('copy-code').disabled=false;status('viewer-status','已读取 '+path+'（'+new Blob([text]).size+' bytes）。','good');}).catch(function(error){currentSource='';$('source').textContent=error.message;$('copy-code').disabled=true;status('viewer-status',error.message,'bad');});}
  $('connect').addEventListener('click',connect);$('admin-key').addEventListener('keydown',function(event){if(event.key==='Enter')connect();});$('disconnect').addEventListener('click',disconnect);$('create').addEventListener('click',createShare);$('refresh-tokens').addEventListener('click',loadTokens);$('copy-code').addEventListener('click',function(){copyText(currentSource,$('copy-code'));});
  if(viewerToken){loadViewer();}
})();
</script>
</body>
</html>
`;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const adminToken = Deno.env.get("CODE_TOKEN") ?? "";
if (encoder.encode(adminToken).byteLength < 32) {
  throw new Error("CODE_TOKEN must be set and contain at least 32 UTF-8 bytes.");
}

const configuredRoot = Deno.env.get("CODE_ROOT") || `${Deno.cwd()}/code`;
const rootAbsolute = configuredRoot.startsWith("/")
  ? configuredRoot
  : `${Deno.cwd()}/${configuredRoot}`;
const rootRealPath = await Deno.realPath(rootAbsolute);
const rootStat = await Deno.stat(rootRealPath);
if (!rootStat.isDirectory) {
  throw new Error(`CODE_ROOT is not a directory: ${rootRealPath}`);
}

const portValue = Number(Deno.env.get("PORT") || "8500");
if (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}
const PORT = portValue;

const pathSeparator = Deno.build.os === "windows" ? "\\" : "/";
const adminTokenHash = await sha256Hex(adminToken);

interface TokenGrant {
  id: string;
  projects: string[];
  createdAt: number;
  expiresAt: number;
  label?: string;
}

const temporaryTokens = new Map<string, TokenGrant>();
let activeRequests = 0;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(data: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...securityHeaders(),
      ...extraHeaders,
    },
  });
}

function securityHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-store, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
}

function errorResponse(status: number, message: string): Response {
  return json({ error: message }, status);
}

function adminUiResponse(): Response {
  const nonce = randomToken();
  return new Response(UI_HTML.replaceAll("__NONCE__", nonce), {
    status: 200,
    headers: {
      ...securityHeaders(),
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getPresentedToken(request: Request, url: URL): string | null {
  const authorization = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (match) return match[1].trim();
  return url.searchParams.get("token");
}

async function isAdmin(request: Request): Promise<boolean> {
  const authorization = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return false;
  return (await sha256Hex(match[1].trim())) === adminTokenHash;
}

async function getTemporaryGrant(request: Request, url: URL): Promise<TokenGrant | null> {
  const candidate = getPresentedToken(request, url);
  if (!candidate) return null;

  const key = await sha256Hex(candidate);
  const grant = temporaryTokens.get(key);
  if (!grant) return null;
  if (grant.expiresAt <= Date.now()) {
    temporaryTokens.delete(key);
    return null;
  }
  return grant;
}

function pruneExpiredTokens(): void {
  const now = Date.now();
  for (const [key, grant] of temporaryTokens) {
    if (grant.expiresAt <= now) temporaryTokens.delete(key);
  }
}

function isValidProjectName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(name) && name !== "..";
}


const excludedDirectories = new Set([
  ".git",
  "node_modules",
  ".deno",
  ".cache",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
]);

function isSensitiveSegment(name: string): boolean {
  const lower = name.toLowerCase();
  if (excludedDirectories.has(lower)) return true;
  if (/^\.env(?:\.|$)/i.test(name)) return true;
  if (/^(?:id_rsa|id_ed25519|id_ecdsa|known_hosts|authorized_keys)$/i.test(name)) return true;
  if (/^(?:credentials?|secrets?)(?:[._-].*)?$/i.test(name)) return true;
  if (/\.(?:pem|key|p12|pfx|keystore)$/i.test(name)) return true;
  if (/^(?:\.npmrc|\.pypirc|\.netrc|\.htpasswd)$/i.test(name)) return true;
  return false;
}

// CODE_PROJECTS maps public/API project identifiers to real directory names
// directly under CODE_ROOT. Example: {"map-api":"my-map-project"}.
// When unset, each valid first-level directory name is also its API identifier.
const configuredProjectsRaw = Deno.env.get("CODE_PROJECTS");
let configuredProjects: Map<string, string> | null = null;
if (configuredProjectsRaw) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(configuredProjectsRaw);
  } catch {
    throw new Error("CODE_PROJECTS must be valid JSON object mapping API names to directory names.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("CODE_PROJECTS must be a JSON object mapping API names to directory names.");
  }
  configuredProjects = new Map<string, string>();
  for (const [apiName, directoryName] of Object.entries(parsed as Record<string, unknown>)) {
    if (
      !isValidProjectName(apiName) || isSensitiveSegment(apiName) ||
      typeof directoryName !== "string" || !isValidProjectName(directoryName) ||
      isSensitiveSegment(directoryName)
    ) {
      throw new Error(`Invalid CODE_PROJECTS entry: ${apiName}`);
    }
    configuredProjects.set(apiName, directoryName);
  }
}


function isWithinDirectory(parent: string, candidate: string): boolean {
  const prefix = parent.endsWith(pathSeparator) ? parent : parent + pathSeparator;
  return candidate === parent || candidate.startsWith(prefix);
}

function getDirectoryNameForProject(project: string): string | null {
  if (!isValidProjectName(project) || isSensitiveSegment(project)) return null;
  if (configuredProjects) return configuredProjects.get(project) ?? null;
  return project;
}

async function getProjectDirectory(project: string): Promise<string> {
  const directoryName = getDirectoryNameForProject(project);
  if (!directoryName) throw new HttpError(404, "Project not found.");

  const candidate = `${rootRealPath}${pathSeparator}${directoryName}`;
  let info: Deno.FileInfo;
  try {
    info = await Deno.lstat(candidate);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) throw new HttpError(404, "Project not found.");
    throw error;
  }
  if (!info.isDirectory || info.isSymlink) throw new HttpError(404, "Project not found.");

  const real = await Deno.realPath(candidate);
  if (!isWithinDirectory(rootRealPath, real)) throw new HttpError(404, "Project not found.");
  return real;
}

async function listAvailableProjects(): Promise<Array<{ name: string; directory: string }>> {
  const candidates: Array<{ name: string; directory: string }> = [];
  if (configuredProjects) {
    for (const [name, directory] of configuredProjects) candidates.push({ name, directory });
  } else {
    for await (const entry of Deno.readDir(rootRealPath)) {
      if (!entry.isDirectory || entry.isSymlink || !isValidProjectName(entry.name) || isSensitiveSegment(entry.name)) continue;
      candidates.push({ name: entry.name, directory: entry.name });
    }
  }

  const available: Array<{ name: string; directory: string }> = [];
  for (const item of candidates.sort((a, b) => a.name.localeCompare(b.name))) {
    try {
      await getProjectDirectory(item.name);
      available.push(item);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }
  return available;
}

async function listGrantedProjects(grant: TokenGrant): Promise<string[]> {
  const result: string[] = [];
  for (const name of grant.projects) {
    try {
      await getProjectDirectory(name);
      result.push(name);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }
  return result;
}

function decodePathSegments(rawSegments: string[]): string[] {
  const result: string[] = [];
  for (const raw of rawSegments) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      throw new HttpError(400, "Malformed URL path.");
    }
    if (
      !segment || segment === "." || segment === ".." ||
      segment.includes("/") || segment.includes("\\") ||
      segment.includes("\0") || isSensitiveSegment(segment)
    ) {
      throw new HttpError(404, "File not found.");
    }
    result.push(segment);
  }
  return result;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const declaredLength = Number(request.headers.get("Content-Length") || "0");
  if (declaredLength > MAX_ADMIN_BODY_BYTES) {
    throw new HttpError(413, "Request body is too large.");
  }

  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "A JSON request body is required.");

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ADMIN_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(413, "Request body is too large.");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new HttpError(400, "Request body must be valid UTF-8 JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON body must be an object.");
  }
  return parsed as Record<string, unknown>;
}

async function createTemporaryToken(request: Request, url: URL): Promise<Response> {
  if (!(await isAdmin(request))) return errorResponse(401, "Invalid admin token.");

  const body = await readJsonBody(request);
  if (!Array.isArray(body.projects) || body.projects.length < 1 || body.projects.length > 50) {
    throw new HttpError(400, "projects must be an array containing 1 to 50 project names.");
  }

  const projects = [...new Set(body.projects.map((item) => {
    if (typeof item !== "string" || !isValidProjectName(item) || isSensitiveSegment(item)) {
      throw new HttpError(400, "Each project name must be a valid project directory name.");
    }
    return item;
  }))];

  for (const project of projects) await getProjectDirectory(project);

  const ttl = body.expires_in === undefined ? 3600 : Number(body.expires_in);
  if (
    !Number.isInteger(ttl) ||
    ttl < MIN_TOKEN_TTL_SECONDS ||
    ttl > MAX_TOKEN_TTL_SECONDS
  ) {
    throw new HttpError(
      400,
      `expires_in must be between ${MIN_TOKEN_TTL_SECONDS} and ${MAX_TOKEN_TTL_SECONDS} seconds.`,
    );
  }

  pruneExpiredTokens();
  if (temporaryTokens.size >= MAX_ACTIVE_TOKENS) {
    throw new HttpError(429, "Too many active temporary tokens. Revoke or wait for existing tokens to expire.");
  }

  const token = randomToken();
  const key = await sha256Hex(token);
  const createdAt = Date.now();
  const expiresAt = createdAt + ttl * 1000;
  const label = typeof body.label === "string" ? body.label.slice(0, 80) : undefined;
  const id = randomToken().slice(0, 16);
  temporaryTokens.set(key, { id, projects, createdAt, expiresAt, label });

  const configuredPublicBase = Deno.env.get("PUBLIC_BASE_URL");
  const publicBase = (configuredPublicBase || `${url.origin}${BASE_PATH}`).replace(/\/+$/, "");
  try {
    const parsedBase = new URL(publicBase);
    if (parsedBase.protocol !== "https:" && parsedBase.hostname !== "localhost" && parsedBase.hostname !== "127.0.0.1") {
      temporaryTokens.delete(key);
      throw new HttpError(500, "PUBLIC_BASE_URL must use HTTPS (except for localhost).");
    }
  } catch (error) {
    temporaryTokens.delete(key);
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, "PUBLIC_BASE_URL is invalid.");
  }

  const tokenParam = `token=${encodeURIComponent(token)}`;
  const shareUrls: Record<string, string> = {};
  const browserUrls: Record<string, string> = {};
  for (const project of projects) {
    // project_urls are machine-readable JSON manifests; browser_urls open the UI.
    shareUrls[project] = `${publicBase}/${encodeURIComponent(project)}/_reader-api?${tokenParam}`;
    browserUrls[project] = `${publicBase}/?${tokenParam}&project=${encodeURIComponent(project)}`;
  }

  return json({
    id,
    token,
    projects,
    label: label ?? null,
    created_at: new Date(createdAt).toISOString(),
    expires_at: new Date(expiresAt).toISOString(),
    expires_in: ttl,
    share_url: `${publicBase}?${tokenParam}`,
    project_urls: shareUrls,
    browser_urls: browserUrls,
    note: "This token is read-only, is limited to the listed projects, and is invalidated when the server restarts.",
  }, 201);
}

async function revokeTemporaryToken(request: Request, url: URL): Promise<Response> {
  if (!(await isAdmin(request))) return errorResponse(401, "Invalid admin token.");
  const body = await readJsonBody(request);
  if (typeof body.id === "string" && body.id.length >= 8) {
    let revoked = false;
    for (const [key, grant] of temporaryTokens) {
      if (grant.id === body.id) {
        temporaryTokens.delete(key);
        revoked = true;
        break;
      }
    }
    return json({ revoked });
  }
  if (typeof body.token === "string" && body.token.length >= 32) {
    const key = await sha256Hex(body.token);
    return json({ revoked: temporaryTokens.delete(key) });
  }
  throw new HttpError(400, "Provide the temporary token id or token to revoke.");
}

interface ManifestFile {
  path: string;
  size: number;
  modified: string | null;
  sha256?: string | null;
}

async function buildManifest(
  projectRoot: string,
  includeHashes: boolean,
): Promise<{ files: ManifestFile[]; directories: string[] }> {
  const files: ManifestFile[] = [];
  const directories: string[] = [];

  async function walk(absoluteDirectory: string, relativeDirectory: string, depth: number): Promise<void> {
    if (depth > MAX_DIRECTORY_DEPTH) {
      throw new HttpError(413, `Project directory depth exceeds ${MAX_DIRECTORY_DEPTH}.`);
    }

    const entries: Deno.DirEntry[] = [];
    for await (const entry of Deno.readDir(absoluteDirectory)) entries.push(entry);
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymlink || isSensitiveSegment(entry.name)) continue;

      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      const absolutePath = `${absoluteDirectory}${pathSeparator}${entry.name}`;
      let info: Deno.FileInfo;
      try {
        info = await Deno.lstat(absolutePath);
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) continue;
        throw error;
      }
      if (info.isSymlink) continue;

      if (info.isDirectory) {
        directories.push(relativePath);
        if (directories.length > MAX_MANIFEST_DIRECTORIES) {
          throw new HttpError(413, `Project contains more than ${MAX_MANIFEST_DIRECTORIES} directories.`);
        }
        await walk(absolutePath, relativePath, depth + 1);
      } else if (info.isFile) {
        files.push({
          path: relativePath,
          size: info.size,
          modified: info.mtime ? info.mtime.toISOString() : null,
        });
        if (files.length > MAX_MANIFEST_FILES) {
          throw new HttpError(413, `Project contains more than ${MAX_MANIFEST_FILES} files.`);
        }

        if (includeHashes) {
          const file = files[files.length - 1];
          if (info.size > MAX_FILE_BYTES) {
            file.sha256 = null;
          } else {
            try {
              const bytes = await Deno.readFile(absolutePath);
              file.sha256 = await sha256Hex(bytes);
            } catch (error) {
              if (error instanceof Deno.errors.NotFound) file.sha256 = null;
              else throw error;
            }
          }
        }
      }
    }
  }

  await walk(projectRoot, "", 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  directories.sort((a, b) => a.localeCompare(b));
  return { files, directories };
}

async function resolveProjectFile(projectRoot: string, segments: string[]): Promise<string> {
  let current = projectRoot;
  for (let index = 0; index < segments.length; index++) {
    current += `${pathSeparator}${segments[index]}`;
    let info: Deno.FileInfo;
    try {
      info = await Deno.lstat(current);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) throw new HttpError(404, "File not found.");
      throw error;
    }
    if (info.isSymlink) throw new HttpError(404, "File not found.");
    if (index < segments.length - 1 && !info.isDirectory) {
      throw new HttpError(404, "File not found.");
    }
    if (index === segments.length - 1 && !info.isFile) {
      throw new HttpError(404, "File not found.");
    }
  }

  const real = await Deno.realPath(current);
  if (!isWithinDirectory(projectRoot, real)) throw new HttpError(404, "File not found.");
  return real;
}


function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]!);
}

function readerApiDocsResponse(project: string, Token: string): Response {
  const safeProject = escapeHtml(project);
  const configuredPublicBase = Deno.env.get("PUBLIC_BASE_URL");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Project Reader API</title>
</head>
<body>
<h1>Deno Project Reader API</h1>
<p>Project: <strong>${safeProject}</strong></p>

<h2>Authentication</h2>
<p>Pass the temporary read token through the token query parameter.</p>
<p>All endpoints are read-only and project-scoped.</p>

<h2>1. Project manifest</h2>
<pre>GET ${configuredPublicBase}${safeProject}?token=${Token}</pre>
<p>Returns a JSON manifest containing files, directories, file sizes and modification times.</p>
<p>Append &amp;hash=1 to include SHA-256 hashes.</p>

<h2>2. Read source file</h2>
<pre>GET ${configuredPublicBase}${safeProject}/{file_path}?token=${Token}</pre>
<p>Default response: text/plain; charset=utf-8</p>

<h2>3. HTML source view</h2>
<pre>GET ${configuredPublicBase}${safeProject}/{file_path}?token=${Token}&amp;format=html</pre>
<p>Returns an HTML document with the source inside a pre element.</p>

<h2>4. JSON source view</h2>
<pre>GET ${configuredPublicBase}${safeProject}/{file_path}?token=${Token}&amp;format=json</pre>
<p>Returns JSON containing path, size, sha256 and content.</p>

<h2>5. API documentation</h2>
<pre>GET ${configuredPublicBase}${safeProject}/_reader-api?token=${Token}</pre>

<h2>Limits</h2>
<ul>
<li>Maximum file size: ${MAX_FILE_BYTES} bytes.</li>
<li>Only UTF-8 text files are supported.</li>
<li>Symlinks and sensitive files are excluded.</li>
<li>Temporary tokens expire automatically.</li>
</ul>

<h2>Examples</h2>
<pre>
${configuredPublicBase}${safeProject}/<filename>.ts?token=${Token}
${configuredPublicBase}${safeProject}/public/<filename>.js?token=${Token}&amp;format=html
${configuredPublicBase}${safeProject}/public/<filename>.js?token=${Token}&amp;format=json
</pre>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      ...securityHeaders(),
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}



async function readProjectFile(
  project: string,
  projectRoot: string,
  fileSegments: string[],
  url: URL,
): Promise<Response> {
  if (fileSegments.length === 0) {
    throw new HttpError(404, "File not found.");
  }

  const filePath = await resolveProjectFile(projectRoot, fileSegments);
  const info = await Deno.stat(filePath);

  if (info.size > MAX_FILE_BYTES) {
    throw new HttpError(
      413,
      `File exceeds the ${MAX_FILE_BYTES} byte read limit.`,
    );
  }

  const bytes = await Deno.readFile(filePath);

  if (bytes.includes(0)) {
    throw new HttpError(415, "This endpoint only serves UTF-8 text files.");
  }

  let content: string;

  try {
    content = decoder.decode(bytes);
  } catch {
    throw new HttpError(415, "This endpoint only serves UTF-8 text files.");
  }

  const relativePath = fileSegments.join("/");
  const format = url.searchParams.get("format") || "text";

  const commonHeaders = {
    ...securityHeaders(),
    "X-Code-Path": relativePath,
    "X-Code-Size": String(bytes.byteLength),
  };

  if (format === "text") {
    return new Response(content, {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": String(bytes.byteLength),
      },
    });
  }

  if (format === "html") {
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(relativePath)}</title>
</head>
<body>
<h1>${escapeHtml(relativePath)}</h1>
<p>Size: ${bytes.byteLength} bytes</p>
<pre>${escapeHtml(content)}</pre>
</body>
</html>`;

    return new Response(html, {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  if (format === "json") {
    const sha256 = await sha256Hex(bytes);

    return new Response(JSON.stringify({
      project,
      path: relativePath,
      size: bytes.byteLength,
      sha256,
      content,
    }, null, 2), {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }

  throw new HttpError(
    400,
    "Unsupported format. Use text, html or json.",
  );
}


async function routeRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname === BASE_PATH) {
    if (method !== "GET") return errorResponse(404, "Not found.");
    return new Response(null, {
      status: 308,
      headers: { Location: `${BASE_PATH}/${url.search}`, ...securityHeaders() },
    });
  }

  if (url.pathname !== `${BASE_PATH}/` && !url.pathname.startsWith(`${BASE_PATH}/`)) {
    return errorResponse(404, "Not found.");
  }

  const remainder = url.pathname.slice(`${BASE_PATH}/`.length);
  const rawSegments = remainder === "" ? [] : remainder.split("/");
  if (rawSegments.at(-1) === "") rawSegments.pop();
  if (rawSegments.some((segment) => segment === "")) return errorResponse(400, "Malformed URL path.");

  let segments: string[];
  try {
    segments = decodePathSegments(rawSegments);
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error.status, error.message);
    throw error;
  }

  if (method === "POST") {
    if (segments.length === 1 && segments[0] === "token") return await createTemporaryToken(request, url);
    if (segments.length === 1 && segments[0] === "revoke") return await revokeTemporaryToken(request, url);
    return errorResponse(404, "Not found.");
  }

  if (method !== "GET") {
    return errorResponse(405, "Method not allowed.");
  }

  if (segments.length === 0 && (request.headers.get("Accept") ?? "").includes("text/html")) {
    return adminUiResponse();
  }

  if (segments.length === 2 && segments[0] === "_admin" && ["projects", "tokens"].includes(segments[1])) {
    if (!(await isAdmin(request))) return errorResponse(401, "Invalid admin token.");
    if (segments[1] === "projects") {
      const projects = await listAvailableProjects();
      return json({ projects });
    }
    pruneExpiredTokens();
    const tokens = Array.from(temporaryTokens.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((grant) => ({
        id: grant.id,
        projects: grant.projects,
        label: grant.label ?? null,
        created_at: new Date(grant.createdAt).toISOString(),
        expires_at: new Date(grant.expiresAt).toISOString(),
      }));
    return json({ tokens });
  }

  const grant = await getTemporaryGrant(request, url);
  if (!grant) return errorResponse(401, "A valid temporary read token is required.");

  const Token = getPresentedToken(request, url);

  if (segments.length === 0) {
    const projects = await listGrantedProjects(grant);
    return json({
      service: "Deno Project Code Reader",
      access: "read-only",
      expires_at: new Date(grant.expiresAt).toISOString(),
      projects: projects.map((project) => ({
        name: project,
        manifest: `${BASE_PATH}/${encodeURIComponent(project)}?token=[TEMP_TOKEN]`,
      })),
      endpoints: {
        project_manifest: `${BASE_PATH}/{project}?token=[TEMP_TOKEN]`,
        file_content: `${BASE_PATH}/{project}/{file_path}?token=[TEMP_TOKEN]`,
        manifest_hashes: "Append &hash=1 to a project manifest URL to calculate SHA-256 hashes.",
      },
    });
  }

  const project = segments[0];
  if (!grant.projects.includes(project)) return errorResponse(404, "Project not found.");
  const projectRoot = await getProjectDirectory(project);

  // Reader API documentation.
  if (segments.length === 2 && segments[1] === "_reader-api") {
    return readerApiDocsResponse(project, Token);
  }

  if (
    segments.length === 1 ||
    (segments.length === 2 && ["manifest", "tree"].includes(segments[1]))
  ) {
    const includeHashes = url.searchParams.get("hash") === "1";
    const manifest = await buildManifest(projectRoot, includeHashes);

    return json({
      project,
      generated_at: new Date().toISOString(),
      file_count: manifest.files.length,
      directory_count: manifest.directories.length,
      max_file_read_bytes: MAX_FILE_BYTES,
      files: manifest.files,
      directories: manifest.directories,
    });
  }

  const fileSegments = segments.slice(1);
  return await readProjectFile(project, projectRoot, fileSegments, url);

}

export async function handleRequest(request: Request): Promise<Response> {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    return errorResponse(503, "Server is busy. Retry the request shortly.");
  }
  activeRequests++;
  try {
    return await routeRequest(request);
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error.status, error.message);
    console.error("[code-server] Request failed:", error);
    return errorResponse(500, "Internal server error.");
  } finally {
    activeRequests--;
  }
}

if (import.meta.main) {
  Deno.serve({ hostname: "127.0.0.1", port: PORT }, handleRequest);
  console.log(`[code-server] Listening on http://127.0.0.1:${PORT}${BASE_PATH}/`);
    if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
      return errorResponse(503, "Server is busy. Retry the request shortly.");
    }
    activeRequests++;
    try {
      return await handleRequest(request);
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error.status, error.message);
      console.error("[code-server] Request failed:", error);
      return errorResponse(500, "Internal server error.");
    } finally {
      activeRequests--;
    }
  console.log(`[code-server] Listening on http://127.0.0.1:${PORT}${BASE_PATH}/`);
console.log(`[code-server] Project root: ${rootRealPath}`);
  console.log(`[code-server] Project mapping: ${configuredProjects ? "CODE_PROJECTS" : "directory names"}`);
  console.log("[code-server] Admin UI: /code/");
  console.log("[code-server] Temporary read tokens are held in memory and cleared on restart.");
}
