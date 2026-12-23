import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'portfolio-consumers-'));
const name = 'multi-exchange-portfolio-monitor';
function npm(args, cwd) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
  });
}
try {
  const pack = JSON.parse(
    npm(['pack', '--json', '--silent', '--pack-destination', root], repo)
      .trim()
      .match(/\[\s*\{[\s\S]*\]$/)[0],
  );
  for (const [kind, source] of [
    ['tarball', join(root, pack[0].filename)],
    ['git', 'git+' + pathToFileURL(resolve(repo)).href],
  ]) {
    const cwd = join(root, kind);
    await mkdir(cwd);
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'consumer', private: true, type: 'module' }),
    );
    npm(['install', source], cwd);
    const pkg = join(cwd, 'node_modules', name);
    const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
    assert.equal(manifest.bin[name], 'dist/cli.js');
    assert.match(npm(['exec', '--offline', '--', name, '--help'], cwd), /flatten/);
    const snap = JSON.parse(
      npm(
        [
          'exec',
          '--offline',
          '--',
          name,
          'snapshot',
          '--fixture',
          join(pkg, 'fixtures/portfolio.json'),
          '--format',
          'json',
        ],
        cwd,
      ),
    );
    assert.equal(snap.totalEquityUsd, '4143.2572');
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import * as api from '${name}';
      assert.equal(api.exchanges.length,10);
      for(const key of ['createAdapters','fetchPublicMarkets','fetchPortfolioSnapshot','aggregateExposure','planCancelAll','executeCancelAll','planFlatten','executeFlatten','PanicJournal']) assert.equal(typeof api[key],'function');
    `,
      ],
      { cwd },
    );
    await writeFile(
      join(cwd, 'consumer.ts'),
      `
      import {createAdapters,fetchPortfolioSnapshot,planFlatten,type Close} from '${name}';
      const adapters=createAdapters({exchanges:['bybit'],env:{}});
      const snapshot=await fetchPortfolioSnapshot({adapters});
      const plan:Close[]=planFlatten(snapshot);
      void plan;
    `,
    );
    execFileSync(
      process.execPath,
      [
        join(repo, 'node_modules/typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--module',
        'NodeNext',
        '--target',
        'ES2022',
        'consumer.ts',
      ],
      { cwd },
    );
    console.log(kind + ' install, CLI, fixture, ESM exports and type declarations passed');
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
