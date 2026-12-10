# FluxPay Smart Contracts

This document covers the smart contract architecture, planned interfaces, build/deploy instructions, and deployment information.

---

## Status

Testnet contracts are deployed. Mainnet deployment will follow a formal security audit.

---

## Network Targets

Stellar identifies networks by a network passphrase rather than a numeric chain ID.

| Network | Passphrase | Purpose |
|---|---|---|
| Stellar Testnet | `Test SDF Network ; September 2015` | Development and integration testing |
| Stellar Mainnet | `Public Global Stellar Network ; September 2015` | Production |

A testnet deployment will be completed during Phase 2. No mainnet deployment will occur before a security audit.

---

## Deployed Contracts

### Payment Contract

| Field | Value |
|---|---|
| **Contract name** | FluxPay Payment Contract |
| **Network** | Stellar Testnet |
| **Network passphrase** | `Test SDF Network ; September 2015` |
| **Contract address** | `CCQDZSMZFW5DMA4ZEL7KVKVAM52PCNEPY3IQUU35FHJGRLL7NRH4RTXQ` |
| **Explorer link** | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CCQDZSMZFW5DMA4ZEL7KVKVAM52PCNEPY3IQUU35FHJGRLL7NRH4RTXQ) |
| **Deployment transaction** | [`77aa9c2bd23c94b655f0441ed3457699e1ec7d00644cf34a577a12606063c7c4`](https://stellar.expert/explorer/testnet/tx/77aa9c2bd23c94b655f0441ed3457699e1ec7d00644cf34a577a12606063c7c4) |
| **Source code verified** | Yes — `packages/contracts/payment/src/lib.rs` |
| **Status** | ✅ Deployed |

### Settlement Contract

| Field | Value |
|---|---|
| **Contract name** | FluxPay Settlement Contract |
| **Network** | Stellar Testnet |
| **Network passphrase** | `Test SDF Network ; September 2015` |
| **Contract address** | `CAQFEFUO47QGF7F5V2HHFNOAQXCVUBFJETSAFIZ2PFS5WQZ7USTXQF3I` |
| **Explorer link** | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CAQFEFUO47QGF7F5V2HHFNOAQXCVUBFJETSAFIZ2PFS5WQZ7USTXQF3I) |
| **Deployment transaction** | [`42cc61504cd2202b2a7654d92db53d8b574d273137c871269deac52457d93aae`](https://stellar.expert/explorer/testnet/tx/42cc61504cd2202b2a7654d92db53d8b574d273137c871269deac52457d93aae) |
| **Source code verified** | Yes — `packages/contracts/settlement/src/lib.rs` |
| **Status** | ✅ Deployed |

---

## Contract Descriptions

### Payment Contract

**Purpose:** Executes on-chain payment logic for every FluxPay transfer. This is the primary contract the backend invokes when a user sends money.

**Role in the product:** When a user completes a send-money flow in WhatsApp, the backend's `ContractService` calls `pay()` on this contract. The contract validates the caller's authorisation, transfers the token from sender to recipient on the Stellar ledger, and emits events that the backend uses to update transaction state.

**Planned functions:**

```rust
/// Initiate a payment from one Stellar address to another.
/// Requires the caller to have authorised via require_auth.
fn pay(
    env: Env,
    from: Address,
    to: Address,
    token: Address,
    amount: i128,
) -> BytesN<32>;  // Returns a unique payment reference

/// Query the status of a payment by its reference.
fn status(env: Env, payment_ref: BytesN<32>) -> PaymentStatus;

/// Retrieve full payment details.
fn get_payment(env: Env, payment_ref: BytesN<32>) -> Payment;

/// Admin: pause the contract in case of an incident.
fn pause(env: Env);

/// Admin: resume the contract after an incident.
fn unpause(env: Env);
```

**Events emitted:**

| Event name | Topics | Data |
|---|---|---|
| `payment_initiated` | `from`, `to` | `amount`, `token`, `payment_ref` |
| `payment_completed` | `payment_ref` | `stellar_tx_hash`, `timestamp` |
| `payment_failed` | `payment_ref` | `reason` |

**Access control:**
- `pay` — requires caller authorisation via `require_auth`; the `from` address must sign
- `pause` / `unpause` — restricted to the contract admin address set at deployment

---

### Settlement Contract

**Purpose:** Tracks settlement obligations after payment confirmation. For crypto-to-fiat flows (e.g. a user withdrawing to a bank account), the Settlement Contract records the obligation on-chain so it can be audited and reconciled.

**Role in the product:** After a payment is confirmed, the backend's settlement engine calls `record()` to register the obligation. When the fiat provider confirms the payout, the backend calls `settle()` to close the record on-chain.

**Planned functions:**

```rust
/// Record a settlement obligation after a confirmed payment.
/// Restricted to the authorised settlement operator.
fn record(
    env: Env,
    payment_ref: BytesN<32>,
    amount: i128,
    currency: Symbol,
) -> BytesN<32>;  // Returns a unique settlement reference

/// Mark a settlement obligation as complete.
/// Restricted to the authorised settlement operator.
fn settle(env: Env, settlement_ref: BytesN<32>) -> SettlementStatus;

/// Mark a settlement as failed with a reason code.
fn fail(env: Env, settlement_ref: BytesN<32>, reason: Symbol);

/// Query settlement status.
fn get_status(env: Env, settlement_ref: BytesN<32>) -> SettlementStatus;
```

**Events emitted:**

| Event name | Topics | Data |
|---|---|---|
| `settlement_recorded` | `settlement_ref` | `payment_ref`, `amount`, `currency` |
| `settlement_completed` | `settlement_ref` | `timestamp` |
| `settlement_failed` | `settlement_ref` | `reason` |

**Access control:**
- `record`, `settle`, `fail` — restricted to the authorised settlement operator address

---

## Building Contracts

Contracts live in `packages/contracts/` and compile to WebAssembly:

```bash
# Build all contracts (optimised, required for deployment)
cargo build --target wasm32-unknown-unknown --release

# Build a single contract
cargo build -p fluxpay-payment --target wasm32-unknown-unknown --release

# Use the Stellar CLI optimiser (reduces contract WASM size)
stellar contract optimize --wasm target/wasm32-unknown-unknown/release/fluxpay_payment.wasm
```

Output is written to `target/wasm32-unknown-unknown/release/`.

---

## Testing Contracts

```bash
# Run all contract tests
cargo test

# Run tests for the payment contract only
cargo test -p fluxpay-payment

# Run a named test
cargo test test_payment_basic_transfer

# Show stdout during tests
cargo test -- --nocapture
```

Contracts are tested using `soroban_sdk::testutils`, which provides an in-process simulated ledger. No live Stellar connection is needed for unit tests.

---

## Deploying to Testnet

After building with `--release`:

```bash
# Deploy the payment contract
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/fluxpay_payment.optimized.wasm \
  --source fluxpay-deployer \
  --network testnet

# Deploy the settlement contract
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/fluxpay_settlement.optimized.wasm \
  --source fluxpay-deployer \
  --network testnet
```

Both commands print a contract address. Add them to your `.env` file:

```bash
FLUXPAY_PAYMENT_CONTRACT_ADDRESS=<payment contract address>
FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS=<settlement contract address>
```

### Invoking the payment contract on testnet

```bash
stellar contract invoke \
  --id $FLUXPAY_PAYMENT_CONTRACT_ADDRESS \
  --source my-testnet-key \
  --network testnet \
  -- pay \
  --from $STELLAR_PUBLIC_KEY \
  --to <recipient-address> \
  --token <token-address> \
  --amount 10000000
```

---

## Security

- All privileged functions enforce caller authorisation via Soroban's `require_auth`.
- No private keys or seed phrases are stored in contract state or emitted in events.
- Integer arithmetic uses checked operations to prevent overflow.
- The contract admin address is set at deployment and cannot be changed without a privileged upgrade.
- Contracts include a pause mechanism to halt operations during an incident.

A formal security audit will be conducted before mainnet deployment. Audit status is tracked in [SECURITY.md](../SECURITY.md).

---

## Known Limitations

This section will be updated once contracts are implemented. Anticipated limitations to document:

- Dependence on Stellar consensus for finality (3–5s typical; longer under network load)
- Crypto-to-fiat settlement relying on third-party provider reliability and regulatory compliance
- Initial admin-controlled upgrade path (intended to evolve toward governance)
- Asset support limited to tokens deployed on Stellar (USDC, XLM initially)
