// Run in a fresh process so even SDKs that inspect process.env start keyless.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
if (process.argv[2] !== '--keyless-child') {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--keyless-child'], {
    env: {},
    stdio: 'inherit',
    timeout: 240000,
  });
  process.exitCode = child.status ?? 1;
} else {
  const { createAdapters, fetchPublicMarkets } = await import('../dist/index.js');
  const { Decimal } = await import('decimal.js');
  await Promise.all(
    createAdapters({ env: {} }).map(async (adapter) => {
      try {
        const rows = await fetchPublicMarkets({
          adapters: [adapter],
          symbols: adapter.exchange === 'hyperliquid' ? ['BTC', 'UBTC'] : ['BTC'],
        });
        for (const market of ['spot', 'perp']) {
          const rule = rows.find((i) => i.market === market && ['USD', 'USDT', 'USDC'].includes(i.quote));
          if (
            !rule ||
            !['price', 'tick', 'step', 'multiplier'].every((k) => new Decimal(rule[k]).gt(0)) ||
            !['minSize', 'minNotional'].every((k) => new Decimal(rule[k]).gte(0))
          )
            throw new Error();
          console.log(
            adapter.exchange,
            market,
            rule.symbol,
            rule.price,
            rule.tick,
            rule.step,
            rule.multiplier,
            rule.minSize,
            rule.minNotional,
          );
        }
      } catch {
        console.error(adapter.exchange, 'public smoke failed');
        process.exitCode = 1;
      }
    }),
  );
}
