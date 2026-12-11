// 发行期 JS 混淆、模块密文打包与 WASM 引导器生成器。
// 设计目标（轻量、零外部依赖、100% 兼容 Electron 45）：
//   1. 词法安全的注释剥离（彻底消除源码中的格式说明与设计注释）；
//   2. 将全部主进程敏感模块打包压缩，再用每作专属 WASM VN-ARX256 加密为随机名 .bin 密文，
//      并从 app.asar 删除明文 .cjs 源码（仅保留 Electron 必需的 preload 极简脚本）；
//   3. 生成字符串表加密、无注释、标识符随机化的轻量 main.cjs 引导器，通过 WASM 字节码引擎解包并
//      在内存模块加载器中提供作品绑定和方法调用回调。
'use strict'

const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { JIT_INVOKE_PARAMETER } = require('./jitMethodVault.cjs')
const { packSealedContainerBuffer } = require('./sealedContainer.cjs')

// ---------- 1. 词法安全的 JS 注释剥离与轻量压缩 ----------

function stripJsComments(source) {
  const out = []
  const len = source.length
  let i = 0
  let state = 'code' // code | single | double | template | lineComment | blockComment | regex
  let templateDepth = 0
  const braceStack = []
  let lastNonWs = ''
  let lastWord = ''

  const canPrecedeRegex = () => {
    if (!lastNonWs) return true
    if ('([{:;,=!?&|+-*~%^<>'.includes(lastNonWs)) return true
    if (['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'instanceof', 'of', 'new', 'yield', 'await', 'else', 'do'].includes(lastWord)) {
      return true
    }
    return false
  }

  while (i < len) {
    const ch = source[i]
    const next = i + 1 < len ? source[i + 1] : ''

    if (state === 'lineComment') {
      if (ch === '\n') {
        out.push('\n')
        state = 'code'
      }
      i += 1
      continue
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        out.push(' ')
        i += 2
        state = 'code'
      } else {
        if (ch === '\n') out.push('\n')
        i += 1
      }
      continue
    }
    if (state === 'single' || state === 'double') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code'
        lastNonWs = ch
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'regex') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === '[') {
        i += 1
        while (i < len) {
          const c2 = source[i]
          out.push(c2)
          if (c2 === '\\' && i + 1 < len) {
            out.push(source[i + 1])
            i += 2
            continue
          }
          i += 1
          if (c2 === ']') break
        }
        continue
      }
      if (ch === '/') {
        state = 'code'
        lastNonWs = '/'
        lastWord = ''
      }
      i += 1
      continue
    }
    if (state === 'template') {
      out.push(ch)
      if (ch === '\\' && i + 1 < len) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === '$' && next === '{') {
        out.push('{')
        i += 2
        templateDepth += 1
        braceStack.push('template')
        state = 'code'
        lastNonWs = '{'
        lastWord = ''
        continue
      }
      if (ch === '`') {
        state = 'code'
        lastNonWs = '`'
        lastWord = ''
      }
      i += 1
      continue
    }

    // state === 'code'
    if (ch === '/' && next === '/') {
      state = 'lineComment'
      i += 2
      continue
    }
    if (ch === '/' && next === '*') {
      state = 'blockComment'
      i += 2
      continue
    }
    if (ch === "'") {
      out.push(ch)
      state = 'single'
      i += 1
      continue
    }
    if (ch === '"') {
      out.push(ch)
      state = 'double'
      i += 1
      continue
    }
    if (ch === '`') {
      out.push(ch)
      state = 'template'
      i += 1
      continue
    }
    if (ch === '/' && canPrecedeRegex()) {
      out.push(ch)
      state = 'regex'
      i += 1
      continue
    }
    if (ch === '{') {
      if (templateDepth > 0) braceStack.push('code')
    } else if (ch === '}') {
      if (braceStack.length > 0) {
        const kind = braceStack.pop()
        if (kind === 'template') {
          templateDepth -= 1
          out.push(ch)
          state = 'template'
          i += 1
          continue
        }
      }
    }

    out.push(ch)
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) {
        lastWord = /[A-Za-z0-9_$]/.test(lastNonWs) ? lastWord + ch : ch
      } else {
        lastWord = ''
      }
      lastNonWs = ch
    }
    i += 1
  }

  return out.join('')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

// ---------- 2. 加密主进程模块包（由每作 WASM VN-ARX256 保护） ----------

function encryptRuntimeBundle(moduleMap, bundleKey32, signingPrivateKeyDer = null) {
  const cleaned = Object.create(null)
  for (const [relPath, rawSource] of Object.entries(moduleMap)) {
    cleaned[relPath] = stripJsComments(rawSource)
  }
  return packSealedContainerBuffer({
    entries: cleaned,
    containerKey32: bundleKey32,
    signingPrivateKeyDer,
  }).buffer
}

// ---------- 3. 混淆后的轻量 main.cjs 引导器 ----------

function encodeStringTable(strings, seedKey) {
  return strings.map((s, idx) => {
    const buf = Buffer.from(s, 'utf8')
    const out = Buffer.alloc(buf.length)
    for (let i = 0; i < buf.length; i += 1) {
      out[i] = buf[i] ^ seedKey[(i + idx * 7) % seedKey.length] ^ ((idx * 31 + i * 13) & 0xff)
    }
    return out.toString('base64')
  })
}

function renderObfuscatedBootstrap({
  wasmRelPath,
  bundleRelPath,
  exportNames,
  proofMask,
  proofTarget,
}) {
  const strSeed = crypto.randomBytes(16)
  const strs = [
    'node:fs',              // 0
    'node:path',            // 1
    'node:zlib',            // 2
    'node:module',          // 3
    'node:crypto',          // 4
    wasmRelPath,            // 5
    bundleRelPath,          // 6
    exportNames.memory,     // 7
    exportNames.transform,  // 8
    exportNames.unlock,     // 9
    'visunovia-game',       // 10
    'meta.idx',             // 11
    'main.cjs',             // 12
    'methods.pak',          // 13
    'core.pak',             // 14
    'ui.pak',               // 15
    'vn-core://',           // 16
    'utf8',                 // 17
    'hex',                  // 18
    'VN-CONT:',             // 19
  ]
  const table = encodeStringTable(strs, strSeed)
  const v = (tag) => `_0x${tag}_${crypto.randomBytes(2).toString('hex')}`
  const idSeed = v('k')
  const idTab = v('t')
  const idDec = v('s')
  const idWasm = v('w')
  const idInst = v('i')
  const idMem = v('m')
  const idXfm = v('x')
  const idUnl = v('u')
  const idPrf = v('p')
  const idOpen = v('o')
  const idCache = v('c')
  const idLoad = v('l')

  return `'use strict';
(function(){
const ${idSeed}=Buffer.from(${JSON.stringify(strSeed.toString('base64'))},'base64');
const ${idTab}=${JSON.stringify(table)};
const ${idDec}=(n)=>{const r=Buffer.from(${idTab}[n],'base64');const o=Buffer.allocUnsafe(r.length);for(let i=0;i<r.length;i+=1)o[i]=r[i]^${idSeed}[(i+n*7)%${idSeed}.length]^((n*31+i*13)&255);return o.toString('utf8');};
const fs=require(${idDec}(0));
const path=require(${idDec}(1));
const zlib=require(${idDec}(2));
const Module=require(${idDec}(3));
const crypto=require(${idDec}(4));
const _0xGameDir=path.join(process.resourcesPath||'',${idDec}(10));
const _0xMetaPath=path.join(_0xGameDir,${idDec}(11));
const _0xMetaHead=fs.readFileSync(_0xMetaPath).subarray(0,4).readUInt32LE(0);
const ${idPrf}=(((_0xMetaHead^${proofMask | 0})>>>0)^${proofTarget | 0})>>>0;
const ${idWasm}=fs.readFileSync(path.join(__dirname,${idDec}(5)));
const ${idInst}=new WebAssembly.Instance(new WebAssembly.Module(${idWasm})).exports;
const ${idMem}=new Uint8Array(${idInst}[${idDec}(7)].buffer);
const ${idXfm}=(inp,k32,n16,off=0)=>{
const out=Buffer.allocUnsafe(inp.length);
${idMem}.set(k32,0x0200);${idMem}.set(n16,0x0240);
let p=0;
while(p<inp.length){const n=Math.min(0x10000,inp.length-p);${idMem}.set(inp.subarray(p,p+n),0x4000);${idInst}[${idDec}(8)](n,(off+p)>>>0);out.set(${idMem}.subarray(0x4000,0x4000+n),p);p+=n;}
${idMem}.fill(0,0x0200,0x0250);
return out;
};
const ${idUnl}=(slot)=>{
const n=${idInst}[${idDec}(9)](slot,${idPrf}|0);
if(n<=0){const e=new Error('游戏内置绑定凭证无效');e.code='EBINDINGPROOF';throw e;}
const b=Buffer.from(${idMem}.subarray(0x0300,0x0300+n));
${idMem}.fill(0,0x0300,0x0300+n);
return b;
};
const _0xPubRaw=${idUnl}(1);
const _0xPubKey=crypto.createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),_0xPubRaw]),format:'der',type:'spki'});
const ${idOpen}=(fileOrBuf,key32,expHashHex,signed)=>{
const isBuf=Buffer.isBuffer(fileOrBuf);
const whole=isBuf?fileOrBuf:fs.readFileSync(fileOrBuf);
if(expHashHex){const h=crypto.createHash('sha256').update(whole).digest('hex');if(h!==expHashHex){const e=new Error('E_SEAL_HASH');e.code='EBADHASH';throw e;}}
const idxLen=whole.readUInt32LE(16);
const sigLen=signed?64:0;
const hdr=whole.subarray(0,20+idxLen);
if(signed){const sig=whole.subarray(20+idxLen,20+idxLen+64);if(!crypto.verify(null,hdr,_0xPubKey,sig)){const e=new Error('E_SEAL_SIG');e.code='EBADSIGNATURE';throw e;}}
const idxComp=${idXfm}(whole.subarray(20,20+idxLen),key32,whole.subarray(0,16),0);
const idxPlain=zlib.gunzipSync(idxComp);idxComp.fill(0);
const entries=(JSON.parse(idxPlain.toString('utf8')).e)||Object.create(null);idxPlain.fill(0);
const pOff=20+idxLen+sigLen;
const fd=isBuf?null:fs.openSync(fileOrBuf,'r');
const kCopy=Buffer.from(key32);
return {
has:(nm)=>Object.prototype.hasOwnProperty.call(entries,String(nm).replace(/\\\\/g,'/').replace(/^\\/+/,'')),
list:()=>Object.keys(entries),
readEntry:(nm)=>{
const k=String(nm).replace(/\\\\/g,'/').replace(/^\\/+/,'');
const m=entries[k];if(!m)return null;
let blob;
if(isBuf){blob=whole.subarray(pOff+m.o,pOff+m.o+m.s);}
else{blob=Buffer.allocUnsafe(m.s);fs.readSync(fd,blob,0,m.s,pOff+m.o);}
const ek=crypto.createHmac('sha256',kCopy).update(${idDec}(19)+k).digest();
const c=${idXfm}(blob.subarray(16),ek,blob.subarray(0,16),0);ek.fill(0);
try{return zlib.gunzipSync(c);}finally{c.fill(0);}
},
close:()=>{if(fd!==null){try{fs.closeSync(fd);}catch{}}kCopy.fill(0);}
};
};
const _0xHashes=${idUnl}(9);
const _0xHMethods=_0xHashes.subarray(0,32).toString('hex');
const _0xHCore=_0xHashes.subarray(32,64).toString('hex');
const _0xHUi=_0xHashes.subarray(64,96).toString('hex');
const _0xBCont=${idOpen}(fs.readFileSync(path.join(__dirname,${idDec}(6))),${idUnl}(3),null,true);
const _0xMCont=${idOpen}(path.join(_0xGameDir,${idDec}(13)),${idUnl}(6),_0xHMethods,true);
const _0xCCont=${idOpen}(path.join(_0xGameDir,${idDec}(14)),${idUnl}(7),_0xHCore,true);
const _0xUCont=${idOpen}(path.join(_0xGameDir,${idDec}(15)),${idUnl}(8),_0xHUi,true);
const _0xJitStats={activeMethods:0,peakActiveMethods:0,totalInvocations:0,totalUnloads:0,modulesLoaded:0,coreEsmLoads:0};
const _0xJit={
i:(id,self,args,fac)=>{
const buf=_0xMCont.readEntry(id);
if(!buf){const e=new Error('E_JIT');e.code='EJITMISSING';throw e;}
_0xJitStats.totalInvocations+=1;_0xJitStats.activeMethods+=1;
if(_0xJitStats.activeMethods>_0xJitStats.peakActiveMethods)_0xJitStats.peakActiveMethods=_0xJitStats.activeMethods;
let fn=null,src=null,done=false;
const unload=()=>{if(done)return;done=true;fn=null;src=null;try{buf.fill(0);}catch{}_0xJitStats.activeMethods-=1;_0xJitStats.totalUnloads+=1;};
try{
src=buf.toString('utf8');buf.fill(0);
fn=fac(src);src=null;
const r=fn.apply(self,args);
if(r&&typeof r.then==='function')return r.then((v)=>{unload();return v;},(e)=>{unload();throw e;});
unload();return r;
}catch(e){unload();throw e;}
},
stats:()=>({..._0xJitStats})
};
if(typeof Module.registerHooks==='function'){
const _0xCorePfx=${idDec}(16);
Module.registerHooks({
resolve:(spec,ctx,next)=>{
if(spec.startsWith(_0xCorePfx))return{url:spec,shortCircuit:true};
if(ctx.parentURL&&ctx.parentURL.startsWith(_0xCorePfx)&&spec.startsWith('./')){
return{url:_0xCorePfx+path.posix.normalize(spec.slice(2)),shortCircuit:true};
}
return next(spec,ctx);
},
load:(url,ctx,next)=>{
if(url.startsWith(_0xCorePfx)){
const rel='core/'+url.slice(_0xCorePfx.length);
const b=_0xCCont.readEntry(rel);
if(b){
_0xJitStats.coreEsmLoads+=1;
const s=b.toString('utf8');b.fill(0);
return{format:'module',source:s,shortCircuit:true};
}
}
return next(url,ctx);
}
});
}
const _0xVault=Object.freeze({
hardened:true,
sharded:true,
sealed:true,
packageId:${idUnl}(5).toString(${idDec}(17)),
metaSha256:${idUnl}(4).toString(${idDec}(18)),
publisherPublicKeyRaw:_0xPubRaw,
async openEmbeddedSource({passphrase,savesRoot}){
const {openSource}=${idLoad}('lib/source.cjs');
const key=${idUnl}(0),metaKey=${idUnl}(2);
try{
return await openSource({
shardedDir:_0xGameDir,packagePath:_0xMetaPath,passphrase,savesRoot,
privateKeyDer:key,metaKey32:metaKey,publisherPublicKeyRaw:_0xPubRaw,requireSignature:true,
expectedMetaSha256:_0xVault.metaSha256,expectedPackageId:_0xVault.packageId,expectedShardVersion:4,
});
}finally{key.fill(0);metaKey.fill(0);}
},
uiContainer:_0xUCont,
coreContainer:_0xCCont,
coreEntryUrl:${idDec}(16)+'index.mjs',
jitStats:()=>_0xJit.stats(),
closeContainers:()=>{_0xBCont.close();_0xMCont.close();_0xCCont.close();_0xUCont.close();},
});
const ${idCache}=Object.create(null);
const _0xExecMem=(cont,key,virtualFull)=>{
if(${idCache}[key])return ${idCache}[key].exports;
const buf=cont.readEntry(key);
if(!buf)return null;
let code=buf.toString('utf8');buf.fill(0);
_0xJitStats.modulesLoaded+=1;
const m=new Module(virtualFull,module);
m.filename=virtualFull;
m.paths=Module._nodeModulePaths(path.dirname(virtualFull));
${idCache}[key]=m;
const dir=path.posix.dirname(key);
const realReq=Module.createRequire(virtualFull);
const locReq=(req)=>{
if(key==='lib/embeddedGame.cjs'&&req==='./embeddedBinding.cjs')return _0xVault;
if(req.startsWith('.')){
const rawNorm=path.posix.normalize(dir==='.'?req:path.posix.join(dir,req));
const norm=rawNorm.replace(/^(\\.\\.\\/)+/,'');
for(const t of [rawNorm,rawNorm+'.cjs',rawNorm+'.js']){
if(_0xBCont.has(t))return _0xExecMem(_0xBCont,t,path.join(__dirname,t));
}
for(const t of [norm,norm+'.cjs',norm+'.js']){
if(_0xCCont.has(t))return _0xExecMem(_0xCCont,t,path.join(process.resourcesPath||__dirname,t));
}
}
if(req==='electron')return require(req);
return realReq(req);
};
m.require=locReq;
let fn=new Function('exports','require','module','__filename','__dirname',${JSON.stringify(JIT_INVOKE_PARAMETER)},code);
code=null;
fn(m.exports,locReq,m,virtualFull,path.dirname(virtualFull),_0xJit.i);
fn=null;
m.loaded=true;
return m.exports;
};
const ${idLoad}=(rel)=>_0xExecMem(_0xBCont,rel,path.join(__dirname,rel));
${idLoad}(${idDec}(12));
})();
`
}

module.exports = {
  stripJsComments,
  encryptRuntimeBundle,
  renderObfuscatedBootstrap,
}
