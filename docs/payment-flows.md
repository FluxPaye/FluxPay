# Payment Flows

This document describes the end-to-end workflows for every payment scenario in FluxPay. Each flow covers the actors involved, the conversation steps in WhatsApp, and what happens on-chain via Stellar.

These are design-level descriptions. They will be updated with implementation details as development progresses.

---

## Actors

| Actor | Description |
|---|---|
| **User** | A person interacting with FluxPay via WhatsApp |
| **WhatsApp Business API** | Delivers messages to the user and receives messages from them |
| **Webhook Handler** | Receives incoming message payloads from Meta and dispatches them |
| **Message Handler** | Conversation state machine; determines context and calls appropriate services |
| **Payment Orchestrator** | Builds and submits Stellar transactions; polls for confirmation |
| **ContractService** | Encapsulates calls to Soroban contract functions |
| **StellarService** | Handles Stellar account management and RPC communication |
| **MongoDB** | Stores user, wallet, and transaction state |
| **Payment Contract** | Soroban smart contract executing on-chain transfers |
| **Settlement Contract** | Soroban smart contract tracking fiat settlement obligations |
| **Stellar Network** | Provides consensus and transaction finality |
| **Fiat Provider** | External partner handling crypto-to-fiat conversion and bank payouts |

---

## Flow 1 — User Registration and Wallet Creation

A new user messages FluxPay for the first time. By the end of this flow they have a verified account and a Stellar wallet.

```
User  ──  "Hi"  ──────────────────────────────────► Message Handler
                                                           │
                                                     state: UNREGISTERED
                                                           │
                                                     "Welcome! What's your name?"
                                                           │
User  ──  "Ada Obi"  ─────────────────────────────► Message Handler
                                                           │
                                                     state: AWAITING_NAME → AWAITING_COUNTRY
                                                           │
                                                     "Which country are you in?"
                                                           │
User  ──  "Nigeria"  ─────────────────────────────► Message Handler
                                                           │
                                                     state: AWAITING_COUNTRY → AWAITING_VERIFICATION
                                                           │
                                                     sends verification code via WhatsApp
                                                           │
User  ──  enters code  ───────────────────────────► Message Handler
                                                           │
                                                     code valid → state: AWAITING_PIN_SETUP
                                                           │
                                                     "Set a 4–6 digit PIN"
                                                           │
User  ──  sets PIN  ──────────────────────────────► Message Handler
                                                           │
                                                     PIN hashed and stored → StellarService
                                                           │
                                                     creates Stellar account
                                                     ContractService initialises wallet
                                                           │
                                                     state: REGISTERED
                                                           │
                                                     "Account ready! Your wallet is active."
```

**Key on-chain step:** `StellarService` generates a Stellar key pair, funds the account via Friendbot (testnet) or a funding mechanism (mainnet), and stores the public key in the `wallets` MongoDB collection.

---

## Flow 2 — Sending Money (Peer-to-Peer Transfer)

A registered user sends funds to another WhatsApp user.

```
User  ──  "Send Money"  ──────────────────────────► Message Handler
                                                           │
                                                     "Enter recipient WhatsApp number"
                                                           │
User  ──  "+12025550123"  ────────────────────────► Message Handler
                                                           │
                                                     looks up recipient in MongoDB
                                                     (new users are prompted to register)
                                                           │
                                                     "How much to send? (USD/XLM)"
                                                           │
User  ──  "$20 USDC"  ────────────────────────────► Message Handler
                                                           │
                                                     "Confirm: Send $20 USDC to Ada? Enter PIN."
                                                           │
User  ──  enters PIN  ────────────────────────────► Message Handler
                                                           │
                                                     PIN verified
                                                           │
                                                     Payment Orchestrator
                                                     │
                                                     ContractService.pay(from, to, token, amount)
                                                     │
                                                     builds + signs Stellar transaction
                                                     │
                                                     submits to Stellar RPC ──► Stellar Network
                                                                                      │
                                                                              Payment Contract
                                                                              validates auth
                                                                              transfers token
                                                                              emits event
                                                                                      │
                                                     polls confirmation (3–5s) ◄───────┘
                                                     │
                                                     updates MongoDB: status → CONFIRMED
                                                     │
                              "✅ Sent $20 USDC" ◄──┘
                                                     │
                              recipient notified ◄───┘  "💸 Ada sent you $20 USDC"
```

**Payment states:**

```
PENDING → SUBMITTED → CONFIRMED
                    ↘ FAILED
```

**Idempotency:** The backend assigns a `payment_ref` before submission. Retries use the same reference — the contract will not execute the same payment twice.

---

## Flow 3 — Checking Balance and Transaction History

```
User  ──  "Balance"  ─────────────────────────────► Message Handler
                                                           │
                                                     StellarService queries account balances
                                                     (USDC, XLM) from Stellar RPC
                                                           │
                                                     "Your wallet:
                                                      USDC: 45.00
                                                      XLM:  12.50"
```

```
User  ──  "History"  ─────────────────────────────► Message Handler
                                                           │
                                                     queries MongoDB transactions collection
                                                     last 5 transactions for this user
                                                           │
                                                     formats and sends as WhatsApp list
```

---

## Flow 4 — Depositing Funds (Bank to Wallet)

A user deposits fiat from their bank account. Funds arrive as USDC in their Stellar wallet.

```
User  ──  "Deposit"  ─────────────────────────────► Message Handler
                                                           │
                                                     "How much would you like to deposit?"
                                                           │
User  ──  "$100"  ────────────────────────────────► Message Handler
                                                           │
                                                     amount validated (zero, negative,
                                                     non-numeric and over-limit input
                                                     are re-prompted)
                                                           │
                                                     DepositService.initiateDeposit
                                                     │
                                                     Transaction created (type deposit,
                                                     status PENDING, reference dep_…)
                                                     │
                                                     FiatProviderService provisions a
                                                     virtual bank account (provider API,
                                                     or mock details on testnet)
                                                           │
                                                     virtual account details sent with
                                                     copy-friendly formatting + transfer
                                                     instructions
                                                           │
                                                     session returns to REGISTERED — the
                                                     pending outcome is tracked on the
                                                     transaction record
                                                           │
User  makes bank transfer ──► Fiat Provider
                                                           │
Fiat Provider ── POST /webhook/fiat (deposit.confirmed)
                                                           │
                                                     DepositService.confirmDeposit
                                                     │
                                                     USDC credited to the user's wallet
                                                     via the Payment Contract (skipped
                                                     in mock/testnet mode)
                                                     │
                                                     Transaction status → CONFIRMED
                                                     │
                              "Your deposit of 100.00 USDC is confirmed… Reference: dep_…" ◄┘
```

**Implementation notes:**

- Amount validation lives in `src/utils/money.ts` (`parseAmount`). It accepts
  currency decoration (`$`, `usd`) and grouping commas, and rejects zero,
  negative, non-numeric, >2-decimal, and over-limit input with a
  user-facing re-prompt while the user stays in the `DEPOSIT` state.
- The deposit reference (`dep_` + 16 hex chars) is generated before any
  external call; the PENDING transaction record is created first so every
  attempt is auditable, and provisioning failures mark it FAILED.
- The virtual account details shown to the user (bank, account name,
  account number, bank code) are persisted on the transaction's
  `bankDetails` sub-document for reconciliation.
- Provider failure webhooks (`deposit.failed`) and the timeout sweeper
  (every 5 minutes; virtual account lifetime `DEPOSIT_TIMEOUT_HOURS`,
  default 24) mark the deposit FAILED and notify the user with the
  `deposit_failed` template.
- Both terminal outcomes reset any lingering `DEPOSIT` session state to
  `REGISTERED`, so no user is left stuck inside the sub-flow.

> Exact deposit mechanics depend on the fiat provider integration. This flow will be updated when a provider is selected.

---

## Flow 5 — Withdrawing Funds (Wallet to Bank)

A user withdraws stablecoins from their Stellar wallet to a bank account.

```
User  ──  "Withdraw"  ────────────────────────────► Message Handler
                                                           │
                                                     "How much to withdraw?"
                                                           │
User  ──  "$50 USDC"  ────────────────────────────► Message Handler
                                                           │
                                                     "Enter bank account details"
                                                           │
User  ──  provides bank details + PIN  ───────────► Message Handler
                                                           │
                                                     PIN verified
                                                           │
                                                     Payment Orchestrator
                                                     ContractService invokes payment contract
                                                     moves USDC to settlement escrow address
                                                           │
                                                     Settlement Contract records obligation
                                                           │
                                                     Settlement Engine calls Fiat Provider
                                                     initiates bank transfer
                                                           │
                                                     Fiat Provider confirms payout
                                                           │
                                                     ContractService.settle(settlement_ref)
                                                           │
                                                     "✅ $50 sent to your bank account."
```

**Settlement states:**

```
PENDING → PROCESSING → SETTLED
                     ↘ FAILED (escalated to operator)
```

---

## Error Handling

| Scenario | Behaviour |
|---|---|
| Transaction rejected by Stellar | Status set to FAILED; user notified with a reason |
| Transaction timeout (no confirmation after retries) | Status set to FAILED; user advised to contact support |
| Incorrect PIN | User warned; account locked after 5 consecutive failures |
| Recipient not registered | User prompted to share the FluxPay WhatsApp number with the recipient first |
| Fiat provider payout failure | Retried up to 3 times; escalated to operator; user notified of delay |
| Insufficient balance | User notified before transaction is submitted; no on-chain transaction created |

---

## Related Documentation

- [Smart contracts](smart-contracts.md) — Payment and Settlement contract function signatures and events
- [Architecture](architecture.md) — conversation state machine and system component diagram
- [API reference](api.md) — REST endpoints for programmatic access to the same payment flows
