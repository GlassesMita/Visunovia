'use strict'

// Unpack each archive into a fresh temporary directory outside the source tree.
const { createHash } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const {execFileSync, spawnSync} = require('node:child_process')
const assert = require('node:assert/strict')
const { checkNightVolumes, checkNightPlayback } = require('./nightFixture.cjs')
const root=path.resolve(__dirname,'../../build/native-player-poc')
const password=process.argv.includes('--encrypted')
const loose=process.argv.includes('--loose')
const split=process.argv.includes('--split')
const sevenZip=process.argv.includes('--7z')
assert([password,loose,process.argv.includes('--auto')].filter(Boolean).length<=1,
  'Choose one of --auto (default), --encrypted or --loose')
assert(!split || !loose,'--loose cannot use --split')
const variant=(password?'encrypted':loose?'packages':'auto')+(split?'-split':'')
const packages=path.join(root,variant)
const sizes=JSON.parse(fs.readFileSync(path.join(packages,'sizes.json'),'utf8'))
const results=path.join(root,sevenZip?variant+'-7z-results':loose?'results':variant+'-results')
const chosen=process.argv.slice(2).filter(v=>!['--auto','--split','--encrypted','--loose','--7z'].includes(v))
const expected={sample:[2,0],scripted:[2,2],canteen:[4,0],night:[3,3]}
const template=fs.readFileSync(path.join(root,'template/Visunovia.Native.exe'))
const version=4

function checkPlayer(host,scriptHost,scripted) {
  const player=fs.readFileSync(host)
  if(loose) return assert(player.equals(template),'Unexpected unbound player image')
  const prefix='Visunovia.ReleaseSlot.v4:'
  const marker=Buffer.from(prefix+'.'.repeat(128)+':EndSlot')
  const offset=template.indexOf(marker)
  assert(offset>=0 && offset===template.lastIndexOf(marker),'Expected a unique VNPN/4 slot in the template')
  const slot=offset+Buffer.byteLength(prefix)
  assert.equal(player.length,template.length)
  assert(player.subarray(0,slot).equals(template.subarray(0,slot)) &&
    player.subarray(slot+128).equals(template.subarray(slot+128)), 'Unexpected player image outside the release slot')
  assert(player.subarray(slot+64,slot+96).some(byte=>byte!==0),'Expected a portable VNPN/4 fixture')
  const digest=scripted?createHash('sha256').update(fs.readFileSync(scriptHost)).digest():Buffer.alloc(32)
  assert(player.subarray(slot+96,slot+128).equals(digest),'Unexpected AOT script host digest')
  assert(!player.equals(template),'Expected the packaged player to carry its own binding')
}

function readHeader(file,length) {
  const buffer=Buffer.alloc(length)
  const fd=fs.openSync(file,'r')
  try { assert.equal(fs.readSync(fd,buffer),length) }
  finally { fs.closeSync(fd) }
  return buffer
}

fs.mkdirSync(results,{recursive:true})

function verify(name) {
  assert(Object.hasOwn(expected,name) && Object.hasOwn(sizes,name))
  const [routes,calls]=expected[name]
  const out=fs.mkdtempSync(path.join(results,name+'-'))
  const temp=fs.realpathSync(os.tmpdir())
  const dir=fs.mkdtempSync(path.join(temp,'Visunovia-Native-'))
  const zip=path.join(packages,name+(sevenZip?'.7z':'.zip'))
  const host=path.join(dir,'Visunovia.Native.exe')
  const log=path.join(out,'run.log')
  try {
    assert.equal(fs.statSync(zip).size,sevenZip?sizes[name].sevenZipBytes:sizes[name].zipBytes)
    if(sevenZip) execFileSync('tar.exe',['-xf',zip,'-C',dir],{windowsHide:true})
    else execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
      '[IO.Compression.ZipFile]::ExtractToDirectory($env:VN_ARCHIVE,$env:VN_TEMP)'],
    {windowsHide:true, env:{...process.env,VN_ARCHIVE:zip,VN_TEMP:dir}})
    const files=fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
    const bytes=files.reduce((sum,f)=>sum+fs.statSync(path.join(f.parentPath,f.name)).size,0)
    assert.equal(bytes,sizes[name].bytes)
    const scriptHost=path.join(dir,'Script.Host/VNScriptHost.exe')
    assert.equal(fs.existsSync(scriptHost),calls>0)
    assert.equal(sizes[name].runtime,calls?'aot':'none')
    if(calls) assert.deepEqual(fs.readdirSync(path.dirname(scriptHost)),['VNScriptHost.exe'])
    checkPlayer(host,scriptHost,calls>0)
    for(const f of files) {
      assert(!/\.(?:dll|pdb|prev|vnscript)$|^ReleaseKeys\.json$/i.test(f.name),f.name)
      if(/\.exe$/i.test(f.name)) assert([host,scriptHost].includes(path.join(f.parentPath,f.name)),f.name)
    }
    if(!loose) {
      const master=path.join(dir,'game.vnpkg')
      const header=readHeader(master,32)
      assert.equal(header.toString('latin1',0,4),'VNPN')
      assert.equal(header.readUInt32LE(4),version)
      assert.equal(header[24],password?1:0,'Unexpected access mode')
      const external=name==='night'
      assert.deepEqual(fs.readdirSync(dir).sort(),
        ['LICENSE','LICENSE-PLAYER','Visunovia.Native.exe','game.vnpkg','licenses',...(external?['Game.Data']:[]),...(calls?['Script.Host']:[])].sort())
      if(external) {
        const volumes=checkNightVolumes(dir,split)
        const lengths=new Set([fs.statSync(master).size])
        for(const file of volumes) {
          const part=path.join(dir,'Game.Data',file)
          const header=readHeader(part,24)
          assert.equal(header.toString('latin1',0,4),'VNPS')
          assert.equal(header.readUInt32LE(4),2)
          const bytes=fs.statSync(part).size
          assert(!lengths.has(bytes),'Unexpected repeated package size '+bytes)
          lengths.add(bytes)
        }
      }
      assert(!fs.existsSync(path.join(dir,'game')) && !fs.existsSync(path.join(dir,'native.json')))
      assert(!files.some(f=>/\.(?:dll|lor|tlor|po|png|mp3|wav)$/i.test(f.name)))
    } else {
      const config=JSON.parse(fs.readFileSync(path.join(dir,'native.json'),'utf8'))
      assert.equal(config.scripted,calls>0)
      assert.equal(config.rid,'win-x64')
      assert.match(config.saveId,/^[a-f0-9]{24}$/)
    }
    for(const name of ['Settings','Saves','VNScripts','UI','Assemblies'])
      assert(!fs.existsSync(path.join(dir,'game',name)),name)
    assert(fs.existsSync(path.join(dir,'licenses/Microsoft.NETCore.App/THIRD-PARTY-NOTICES.TXT')))
    const env={...process.env,PATH:path.join(process.env.SystemRoot,'System32'),DOTNET_ROOT:path.join(dir,'no-shared-dotnet'),
      NODE_PATH:'',NODE_OPTIONS:'',VISUNOVIA_NATIVE_TEST:out}
    // Never let a passphrase inherited from the shell satisfy an automatic launch.
    for(const key of Object.keys(env)) if(key.toUpperCase()==='VISUNOVIA_GAME_PASSPHRASE') delete env[key]
    env.DOTNET_ROOT_X64=env.DOTNET_ROOT
    env.DOTNET_MULTILEVEL_LOOKUP='0'
    if(name==='night' && !password) {
      // Only the disposable ZIP extraction is modified. A missing theme
      // must fail before loading the game or running any script.
      const theme=path.join(dir,'Game.Data','Theme.Part0001.vnpkg')
      fs.renameSync(theme,theme+'.held')
      try {
        const missing=spawnSync(host,['--test',name,out],{cwd:dir,timeout:10000,windowsHide:true,env})
        const message=fs.readFileSync(log,'utf8')
        assert.equal(missing.status,1,message.slice(-350))
        assert.match(message,/分卷不完整/)
        assert.doesNotMatch(message,/^Game |^AOT invoke /m)
        fs.copyFileSync(log,path.join(out,'missing-theme.log'))
      } finally { fs.renameSync(theme+'.held',theme) }
    }
    if(password) {
      env.VISUNOVIA_GAME_PASSPHRASE='NativeDemo-41-测试'
      for(const missing of ['', 'different-fixture-passphrase']) {
        const denied=spawnSync(host,['--test',name,out],{cwd:dir,timeout:10000,windowsHide:true,encoding:'utf8',
          env:{...env,VISUNOVIA_GAME_PASSPHRASE:missing}})
        assert.equal(denied.status,1)
        const message=fs.readFileSync(log,'utf8')
        assert(message.includes('启动口令') && !message.includes('Non-IL NativeAOT') && !message.includes('Game '),message.slice(-350))
      }
    }
    if(calls) {
      const blocked=spawnSync(host,['--test',name,out],{cwd:dir,timeout:10000,windowsHide:true,encoding:'utf8',
        env:{...env,VISUNOVIA_NATIVE_TEST:''}})
      assert.equal(blocked.status,1)
      const deniedLog=fs.readFileSync(log,'utf8')
      assert.match(deniedLog,/Missing test-runner approval/)
      assert.doesNotMatch(deniedLog,/Non-IL NativeAOT|AOT invoke /)
    }
    const args=['--test',name,out]
    if(!loose) args.push(path.join(dir,'game.vnpkg'))
    const run=spawnSync(host,args,{cwd:dir,timeout:150000,windowsHide:true,encoding:'utf8',env})
    const text=fs.existsSync(log)?fs.readFileSync(log,'utf8'):''
    if(run.status!==0||!text.includes('PASS '+name+' routes='+routes+' '))
      throw Error('Exit '+run.status+' '+(run.error?.message||'')+' '+run.stderr+'\n'+text.slice(-1150))
    assert(text.includes('NativeAOT=True') && text.includes('Restore OK '))
    assert.match(text,/^Scene resources released .+ before=[1-9]\d*\/\d+ images=0 clips=0\r?$/m)
    assert.match(text,/^Window class=VisunoviaWndClass\r?$/m)
    assert.equal(text.includes('VNPN/4 NativeAOT package opened'),!loose)
    assert(text.includes(' AOT='+calls+' audio='),'Unexpected AOT call count')
    if(password) assert(!text.includes(env.VISUNOVIA_GAME_PASSPHRASE))
    assert(text.includes('Slots OK ') && fs.existsSync(path.join(out,'slot-2.json')))
    const rings=Array.from(text.matchAll(/PCM ring: .* = (\d+) bytes/g),m=>Number(m[1]))
    assert(rings.length && rings.every(n=>n>0 && n<=256*1024),'Unexpected audio ring size')
    assert.equal((text.match(/AOT invoke [^\n]*\.OnEvent/g)||[]).length,calls)
    assert.equal(text.includes('Non-IL NativeAOT'),calls>0)
    assert(!/Audio failed|Audio source unavailable|Event skipped|Decoded only|Audio unavailable/.test(text),'Missing asset, unsupported event or audio error. Check '+log)
    assert(text.includes('XAudio2 '))
    if(name==='night') {
      checkNightPlayback(text,out)
      assert(text.includes('XAudio2 in_hell_we_live_lament.mp3') && text.includes('night-drive-archive.OnEvent'))
      assert(/XAudio2 blip\.wav:[^\n]+gain=0\.4/.test(text),'Missing script volume override')
    }
    const resume=spawnSync(host,['--restore-test',name,out],{cwd:dir,timeout:40000,windowsHide:true,encoding:'utf8',env})
    const resumed=fs.readFileSync(path.join(out,'restore.log'),'utf8')
    assert(resume.status===0 && resumed.includes('PASS restart '+name) && !resumed.includes('AOT invoke '),resumed.slice(-600))
    if(name==='night') checkNightPlayback(resumed)
    if(!loose) {
      assert(resumed.includes('VNPN/'+version+' NativeAOT package opened'),'Restore used a different package format')
      const after=fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
      assert.deepEqual(after.map(f=>path.join(f.parentPath,f.name)),files.map(f=>path.join(f.parentPath,f.name)))
    }
    const shots=fs.readdirSync(out).filter(n=>n.endsWith('.bmp'))
    assert(shots.length>=4)
    for(const n of shots) {
      const pixels=fs.readFileSync(path.join(out,n))
      assert(pixels.readUInt16LE()===0x4d42 && pixels.length>100000)
      const colors=new Set()
      for(let i=54;i+4<pixels.length;i+=404) colors.add(pixels.readUInt32LE(i))
      assert(colors.size>=8,'Blank frame: '+n)
    }
    // Preserve BMP evidence and produce lossless PNGs for convenient viewing.
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing; " +
      'Get-ChildItem -LiteralPath $env:VN_OUT -Filter *.bmp | ForEach-Object { ' +
      '$image=[Drawing.Bitmap]::FromFile($_.FullName); try { $image.Save([IO.Path]::ChangeExtension($_.FullName,".png"), [Drawing.Imaging.ImageFormat]::Png) } finally { $image.Dispose() } }'],
      {windowsHide:true,env:{...process.env,VN_OUT:out}})
    const dest=path.join(results,name)
    if(fs.existsSync(dest)){
      assert.equal(fs.realpathSync(dest),dest)
      const history=fs.mkdtempSync(path.join(results,'previous-'))
      fs.renameSync(dest,path.join(history,name))
    }
    fs.renameSync(out,dest)
    console.log(text.split(/\r?\n/).find(s=>s.startsWith('PASS ')),shots.length+' screenshots')
  } finally {
    if(fs.realpathSync(dir)===dir && path.dirname(dir)===temp && path.basename(dir).startsWith('Visunovia-Native-'))
      fs.rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}
for(const name of (chosen.length?chosen:Object.keys(sizes))){
  try { verify(name) }
  catch(e){ console.error(name,e.message);process.exitCode=1 }
}
