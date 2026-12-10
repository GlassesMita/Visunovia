// 最小联调脚本：编译 samples/WeatherScripts，起宿主，走一遍
// hello → load → schema → setValues → invoke → dispose。
//
//   dotnet build VNScriptHost/VNScriptHost.csproj -c Release
//   dotnet build samples/WeatherScripts/WeatherScripts.csproj -c Release
//   node samples/drive.mjs
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostDll = path.join(here, '..', 'VNScriptHost', 'bin', 'Release', 'net10.0', 'VNScriptHost.dll');
const bundle = path.join(here, 'WeatherScripts', 'bin', 'Release', 'net10.0');

const host = spawn('dotnet', [hostDll], { stdio: ['pipe', 'pipe', 'pipe'] });

host.stderr.on('data', (chunk) => process.stderr.write(`[host] ${chunk}`));

const lines = createInterface({ input: host.stdout });
const pending = new Map();
let nextId = 1;

lines.on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  const waiter = pending.get(message.id);
  if (waiter) {
    pending.delete(message.id);
    waiter(message);
  }
});

function call(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.ok) resolve(message.result);
      else reject(new Error(`${message.error?.code}: ${message.error?.message}`));
    });
    host.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

const hello = await call('hello');
section('hello');
console.log(hello);

const loaded = await call('load', { bundle });
section('load');
console.log(JSON.stringify(loaded, null, 2));

const schema = await call('schema', { script: 'weather' });
section('schema');
console.log(JSON.stringify(schema, null, 2));

const patched = await call('setValues', {
  script: 'weather',
  values: {
    Chance: 9.5,             // 越界，应被 [Range(0,1)] 钳制到 1
    FadeSeconds: 0.4,
    Ambience: 'Assets/Audio/wind.ogg',
    Mode: 'Manual',
    Anchor: { X: 0.25, Y: 0.75 },
    Tint: { R: 1, G: 0.5, B: 0.2, A: 1 },
    Diagnostics: 'tampered', // [ReadOnly]，应被拒绝
    Missing: 1,              // 不存在，应报错
  },
});
section('setValues');
console.log(JSON.stringify({ applied: patched.applied, errors: patched.errors }, null, 2));

const describe = await call('invoke', { script: 'weather', method: 'Describe' });
section('invoke Describe');
console.log(describe);

await call('dispose');
host.stdin.end();
host.kill();
