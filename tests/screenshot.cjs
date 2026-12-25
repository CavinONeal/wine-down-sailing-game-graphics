// Usage: node tests/screenshot.cjs '[{"o":"menu","q":"q=low","js":"0"}]'  (needs Playwright; writes menu.png)
const {chromium}=require('playwright');const http=require('http'),fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..'),T={'.js':'text/javascript','.css':'text/css','.html':'text/html'};
const srv=http.createServer((q,r)=>{const f=path.join(root,decodeURIComponent(q.url.split('?')[0]).replace(/\/$/,'/index.html'));fs.readFile(f,(e,d)=>{r.writeHead(e?404:200,{'content-type':T[path.extname(f)]||'application/octet-stream'});r.end(e?'':d)})}).listen(0);
process.on('unhandledRejection',e=>{console.log('FAIL',String(e.message).slice(0,300));process.exit(1)});
(async()=>{const P=srv.address().port;const jobs=JSON.parse(process.argv[2]);const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
for(const j of jobs){const p=await b.newPage({viewport:{width:j.w||1280,height:j.h||720},hasTouch:!!j.touch,isMobile:!!j.touch});p.setDefaultTimeout(70000);const seen={};p.on('console',m=>{const k=m.text().replace(/0x\w+/,'').slice(0,120);seen[k]=(seen[k]||0)+1;if(seen[k]<2&&['error','warning'].includes(m.type())&&!/ReadPixels|GPU stall/.test(m.text()))console.log(j.o,m.text().slice(0,900))});let bad;const fail=new Promise((_,r)=>bad=r);fail.catch(()=>{});p.on('pageerror',e=>{console.log('PE',j.o,e.name,e.message,(e.stack||'').slice(0,700));bad(new Error('page error'))});
await p.route(/fonts\.g/,r=>r.abort());
const t0=Date.now();await p.addInitScript(()=>{window.__hold=true});await p.goto(`http://localhost:${P}/?scale=1&${j.q||''}`);await Promise.race([fail,p.waitForFunction('window.__ready||/could not|needs/.test(document.getElementById("load").textContent)',null,{timeout:+process.env.BOOT||60000,polling:250})]);console.log(j.o,'boot',Date.now()-t0);
await p.addStyleTag({content:'#load{display:none!important}'});
const r=await p.evaluate(j.js);if(r!==undefined)console.log(j.o,JSON.stringify(r));if(j.o)await p.screenshot({path:j.o+'.png',timeout:120000});for(const k in seen)if(seen[k]>1)console.log(j.o,'x'+seen[k],k.slice(0,90));await p.close();}
await b.close();srv.close()})();
