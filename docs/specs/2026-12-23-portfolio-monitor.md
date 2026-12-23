# Portfolio monitor v0.1.0

## Goal

Provide a typed Node 20+ ESM library and CLI to inspect ten exchanges and safely preview or dispatch scoped cancels and reduce-only perpetual closes.

## Decisions

- Pin the exchange SDKs and use their REST APIs through injectable clients. Keep public reads separate from authenticated operations. Support linear contracts only.
- Represent financial quantities as decimal strings at the API boundary. Preserve venue instrument identifiers. Convert contract sizes into base exposure before aggregation.
- Share planning and execution between CLI and library. Validate the entire plan and journal the intent durably before sending requests. Treat an interrupted or ambiguous submission as consumed. Serialize writers across processes.
- Ship an offline fixture and isolate snapshot errors by exchange. Fixture execution cannot place real orders.

## Acceptance criteria

All ten adapters supply public rules and pricing, private balances, positions, orders, cancellation and protected IOC closes. Snapshots show exposure, equity, PnL and venue health. Panic operations default to previews and enforce confirmation, scoping, allowlists and caps. The CLI supports snapshot, watch, cancel-all, flatten and journal inspection.

## Test plan

Exercise SDK-shaped responses, normalization, aggregation, decimal rounding, guards, cross-process journal handling and CLI subprocesses with networking disabled. Typecheck and build. Install both the packed release and local git checkout into temporary consumers and verify the CLI and ESM API. Provide a separate opt-in public-only smoke script. Do not contact production exchanges during development.
