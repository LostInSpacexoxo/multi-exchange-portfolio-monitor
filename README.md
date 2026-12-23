# multi-exchange-portfolio-monitor

## Install from GitHub

Use Node.js 20 or later. GitHub installation is available while npm publishing is rate-limited.

```sh
git clone https://github.com/LostInSpacexoxo/multi-exchange-portfolio-monitor.git
cd multi-exchange-portfolio-monitor
npm install
node dist/cli.js snapshot --fixture fixtures/portfolio.json
```

To install the library and CLI in another project, run these commands from that project.

```sh
npm install git+https://github.com/LostInSpacexoxo/multi-exchange-portfolio-monitor.git
npm exec --offline -- multi-exchange-portfolio-monitor --help
npm exec --offline -- multi-exchange-portfolio-monitor snapshot --fixture node_modules/multi-exchange-portfolio-monitor/fixtures/portfolio.json
```

This MIT-licensed TypeScript ESM package combines spot balances, perpetual positions and open orders across ten exchanges. It uses the Siebly SDKs because they are easy to use. They handle request signing and provide typed models and consistent exchange wrappers. The monitor adds decimal valuation, exposure aggregation and journaled panic actions. It collects no telemetry.

## Read a portfolio

```sh
node dist/cli.js snapshot --fixture fixtures/portfolio.json --exchanges gateio,bybit --symbols BTC,ETH --format json
node dist/cli.js watch --fixture fixtures/portfolio.json --interval-sec 10 --iterations 3
node dist/cli.js snapshot --exchanges binance,kraken
```

The first two commands run offline. The third uses the configured accounts. Select exchanges by the IDs below and symbols by native instrument ID or base asset. A bounded watch prints one snapshot per iteration. JSON watch output contains one complete object per line.

Financial values are decimal strings. Spot balances use venue-local mid or mark prices and can convert through intermediate pairs. USD, USDC and USDT are valued at one dollar each. Perpetual notional is absolute contract quantity × contract multiplier × reference price. A short contributes negative base and dollar exposure. Gross exposure adds the absolute contributions.

Equity sums the selected wallet values and unrealized PnL. The JSON contains a status for each selected venue. A failed venue leaves the other venues readable and sets equity to `null`. An asset without a USD conversion path also has a `null` valuation. Leverage, liquidation price and other optional fields are nullable where the venue omits them. Open-order quantities report their unit in `quantityUnit`.

## SDKs and account configuration

Public market data needs no credentials. For account reads and live actions, supply the relevant variables through the process environment. The exchange scope is one configured account per venue. Spot and perpetual orders come from the venues’ ordinary open-order APIs. Separate algorithmic strategy books, options, dated futures, inverse contracts, earn products and subaccount enumeration are outside this release.

| Exchange ID | Markets | Environment variables | Pinned SDK | Source |
| --- | --- | --- | --- | --- |
| `gateio` | Spot, USDT linear | `GATEIO_API_KEY`, `GATEIO_API_SECRET` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) | [GitHub](https://github.com/sieblyio/gateio-api) |
| `kucoin` | Spot, USDT linear | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) | [GitHub](https://github.com/sieblyio/kucoin-api) |
| `coinbase` | Advanced Trade spot, Global USDC linear | `COINBASE_API_KEY`, `COINBASE_API_SECRET` (CDP private key) | [coinbase-api 1.5.0](https://www.npmjs.com/package/coinbase-api/v/1.5.0) | [GitHub](https://github.com/sieblyio/coinbase-api) |
| `hyperliquid` | Spot, USDC linear | `HYPERLIQUID_ACCOUNT_ADDRESS` for reads, plus `HYPERLIQUID_PRIVATE_KEY` for live actions | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) | [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| `kraken` | Spot, USD linear | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET`, `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET` | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) | [GitHub](https://github.com/sieblyio/kraken-api) |
| `htx` | Spot, USDT linear, isolated and cross margin | `HTX_API_KEY`, `HTX_API_SECRET` | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) | [GitHub](https://github.com/sieblyio/htx-api) |
| `binance` | Spot, USDⓈ-M USDT linear | `BINANCE_API_KEY`, `BINANCE_API_SECRET` | [binance 3.8.0](https://www.npmjs.com/package/binance/v/3.8.0) | [GitHub](https://github.com/sieblyio/binance) |
| `bybit` | Unified spot, USDT linear | `BYBIT_API_KEY`, `BYBIT_API_SECRET` | [bybit-api 4.10.1](https://www.npmjs.com/package/bybit-api/v/4.10.1) | [GitHub](https://github.com/sieblyio/bybit-api) |
| `okx` | Trading-account spot, USDT linear swaps | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` | [okx-api 3.3.1](https://www.npmjs.com/package/okx-api/v/3.3.1) | [GitHub](https://github.com/sieblyio/okx-api) |
| `bitget` | Classic spot, USDT linear | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` | [bitget-api 3.4.0](https://www.npmjs.com/package/bitget-api/v/3.4.0) | [GitHub](https://github.com/sieblyio/bitget-api) |

## Preview or execute a panic action

Both commands default to dry-run. A fixture preview runs entirely offline. A preview against an exchange needs account reads to discover its orders or positions. Only a confirmed live run can send a cancellation or closing order.

| Control | `cancel-all` | `flatten` |
| --- | --- | --- |
| Scope | `--exchanges`, `--symbols`, `--markets`, `--client-id-prefix` | `--exchanges`, `--symbols`, perpetuals only |
| Live authorization | `--live --confirm` and configured credentials | `--live --confirm` and configured credentials |
| Unscoped live orders | Requires `--include-unscoped` when the prefix is absent | Closes selected positions with explicit reduce-only IOC limits |
| Maximum orders per live run | `--max-orders 50` | `--max-orders 20` |
| Live notional caps | — | `--max-notional 500` per order, `--max-total-notional 2000` per run, in USD |
| Allowlist | `--allow-exchanges` and `--allow-symbols`, comma-separated | Same |

For example, preview a bounded close on a configured account, then inspect its journal entry.

```sh
node dist/cli.js flatten --exchanges bybit --symbols ETH --allow-exchanges bybit --allow-symbols ETH --protection-bps 25 --max-orders 1 --max-notional 400 --max-total-notional 400 --action-id desk-close-001
node dist/cli.js status --action-id desk-close-001 --format json
```

Adding **both** `--live --confirm` to that command enables dispatch. Execution refreshes the snapshot and validates the whole plan before sending its first request. Any failed venue, allowlist violation or cap breach blocks dispatch. Fixture adapters always reject live execution.

Flatten rounds size down to the venue step. It floors a buy limit and ceilings a sell limit so rounding preserves the protection band (25 basis points by default). It checks minimum size and notional after rounding. Caps use the larger of mark-price and limit-price notional. An IOC order can fill partially or expire. Take another snapshot to see the remaining position. Binance and Bitget require one-way mode for this explicit reduce-only close. Gate fractional sizes and Hyperliquid’s price-dependent precision are handled separately. [Gate contract sizes](https://www.gate.com/docs/developers/apiv4/en/futures/) · [Hyperliquid tick and lot sizes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)

## Journal and recovery

The default journal is `./panic-journal.jsonl`. Use the same `--journal FILE` and `--action-id ID` across retries. An omitted ID generates a new UUID. Concurrent processes coordinate on a sibling `.locks` directory on the same host and local filesystem.

A dry run records the plan and leaves its ID available for a live run. A live run flushes the entire intent to disk before dispatch, then flushes a receipt for each attempted request. Once the live intent exists, another invocation with that ID is refused. An acknowledged receipt means the venue acknowledged the request. An ambiguous response stops further dispatch and records `unknown`. A process crash can leave an intent without a receipt. Inspect `status --format json` and reconcile with the venue before starting another action ID. Keep the journal across restarts.

## Library

```js
import {
  createAdapters, fetchPublicMarkets, fixtureAdapters, fetchPortfolioSnapshot,
  aggregateExposure, planCancelAll, planFlatten, executeFlatten, PanicJournal
} from 'multi-exchange-portfolio-monitor';

const publicAdapters = createAdapters({ exchanges: ['kraken', 'bybit'], env: {} });
const markets = await fetchPublicMarkets({ adapters: publicAdapters, symbols: ['BTC'] });

const adapters = await fixtureAdapters('fixtures/portfolio.json');
const snapshot = await fetchPortfolioSnapshot({ adapters });
console.log(aggregateExposure(snapshot));
console.log(planCancelAll(snapshot, { markets: ['spot'], clientIdPrefix: 't-desk-' }));
console.log(planFlatten(snapshot, { protectionBps: '25' }));

const journal = new PanicJournal('./panic-journal.jsonl');
await executeFlatten({ adapters, journal, actionId: 'offline-preview' });
```

From an installed consumer, pass the fixture path in the installation example. Both `executeCancelAll` and `executeFlatten` accept typed options corresponding to the CLI flags in camel case. They return the action ID, plan and receipts. Pure planning functions operate on an existing snapshot. For dependency injection, pass `createAdapters({ exchanges, clients, env })`. Each entry in `clients` is a tuple of SDK instances or SDK-shaped mocks, ordered spot then perpetual for split clients, or a single-element tuple for a shared client.

## Fixture output

The following commands were run in order with the bundled two-venue portfolio and an empty journal.

```console
$ node dist/cli.js snapshot --fixture fixtures/portfolio.json
Equity USD 4143.2572   Unrealized PnL USD 3.2572

Balances
exchange  asset  free   locked  total  usdValue
gateio    BTC    0.024  0.001   0.025  1600
gateio    USDT   352    48      400    400
bybit     ETH    0.45   0       0.45   1440
bybit     USDT   640    60      700    700

Positions
exchange  symbol    side   contracts  baseSize  entryPrice  markPrice  notionalUsd  unrealizedPnlUsd  leverage  liquidationPrice
gateio    BTC_USDT  short  35         0.0035    64300       64100      224.35       0.7               3         85400
bybit     ETHUSDT   long   0.12       0.12      3180        3201.31    384.1572     2.5572            2         1610

Open orders
exchange  market  symbol    orderId  clientOrderId  side  type   price  quantity  quantityUnit  filled  remaining  reduceOnly  createdAt
gateio    spot    BTC_USDT  17021    t-desk-btc-1   sell  limit  65500  0.002     base          0.001   0.001      false       2026-12-22T09:05:00.000Z
gateio    perp    BTC_USDT  19405    -              buy   limit  62600  15        contracts     0       15         true        2026-12-22T10:00:00.000Z
bybit     perp    ETHUSDT   20481    t-desk-eth-2   buy   limit  3090   0.05      contracts     0       0.05       false       2026-12-22T11:10:00.000Z

Exposure
base  netBase  grossBase  netUsd     grossUsd
BTC   0.0215   0.0285     1375.65    1824.35
ETH   0.57     0.57       1824.1572  1824.1572
USDT  1100     1100       1100       1100

Venues
exchange  ok    error
gateio    true  -
bybit     true  -
```

```console
$ node dist/cli.js cancel-all --fixture fixtures/portfolio.json --client-id-prefix t-desk- --action-id demo-cancel
DRY RUN cancel-all demo-cancel
exchange  market  symbol    orderId  clientOrderId
gateio    spot    BTC_USDT  17021    t-desk-btc-1
bybit     perp    ETHUSDT   20481    t-desk-eth-2
```

```console
$ node dist/cli.js flatten --fixture fixtures/portfolio.json --action-id demo-flatten
DRY RUN flatten demo-flatten
exchange  market  symbol    positionSize  side  quantity  limitPrice  estimatedNotional  riskNotional  reduceOnly  timeInForce
gateio    perp    BTC_USDT  35            buy   35        64260.2     224.9107           224.9107      true        IOC
bybit     perp    ETHUSDT   0.12          sell  0.12      3193.35     383.202            384.1572      true        IOC
```

```console
$ node dist/cli.js status --fixture fixtures/portfolio.json
at                        action      actionId      event    orders  index  outcome  orderId
2026-12-23T12:52:50.956Z  cancel-all  demo-cancel   dry-run  2       -      -        -
2026-12-23T12:52:51.313Z  flatten     demo-flatten  dry-run  2       -      -        -
```

## Verification

Run the offline checks from the checkout.

```sh
npm run typecheck
npm run build
npm test
npm run verify:package
```

The tests block TCP and fetch in the test runner and CLI subprocesses. Package verification installs both a tarball and the local Git checkout into temporary consumers. It checks the CLI, fixture snapshot, ESM exports and TypeScript declarations.

`npm run test:live` is a separate, opt-in public smoke check. It starts a child process with an empty environment and reads spot and perpetual prices and rules across all ten venues. Results depend on venue availability and regional access.

[MIT license](LICENSE)
