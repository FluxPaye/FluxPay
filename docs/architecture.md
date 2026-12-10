# FluxPay Architecture

This document describes the intended architecture of FluxPay. It reflects the current design and will be updated as implementation progresses.

---

## Overview

FluxPay is a cross-border payments platform delivered through WhatsApp and settled on the Stellar blockchain. It combines two distinct technical layers:

- **Off-chain layer** — a Node.js/TypeScript backend that handles conversation state, user accounts, and orchestrates payments
- **On-chain layer** — Soroban smart contracts written in Rust that execute and settle payments on the Stellar network

The WhatsApp Business API is the user interface. Users never interact with a website or mobile app — the entire experience runs inside WhatsApp.

---

## System Diagram

```
┌──────────────────┐     ┌──────────────────────────────────────┐
│   End User       │     │         FluxPay Backend              │
│   (WhatsApp)     │     │                                      │
│                  │     │  ┌───────────┐   ┌────────────────┐  │
│  Sends message ──┼────►│  │  Webhook  │   │  Message       │  │
│                  │     │  │  Handler  │──►│  Handler       │  │
│  Receives reply ◄┼─────┼──│           │   │  (State        │  │
│                  │     │  └───────────┘   │   Machine)     │  │
└──────────────────┘     │                  └───────┬────────┘  │
                         │                          │            │
         WhatsApp        │  ┌───────────┐   ┌───────▼────────┐  │
         Business API    │  │ MongoDB   │◄──│  Payment       │  │
         (Meta Graph)    │  │ Database  │   │  Orchestrator  │  │
                         │  └───────────┘   └───────┬────────┘  │
                         └──────────────────────────┼───────────┘
                                                     │
                                    ┌────────────────▼──────────────┐
                                    │        Stellar Network         │
                                    │                                │
                                    │  ┌──────────────────────────┐  │
                                    │  │   Payment Contract       │  │
                                    │  │   (Soroban / Rust)       │  │
                                    │  └──────────────────────────┘  │
                                    │  ┌──────────────────────────┐  │
                                    │  │   Settlement Contract    │  │
                                    │  │   (Soroban / Rust)       │  │
                                    │  └──────────────────────────┘  │
                                    └───────────────────────────────┘
```

---

## Layer Descriptions

### WhatsApp Business API

FluxPay registers a webhook URL with Meta's Graph API. When a user sends a message, Meta posts the message payload to the webhook. FluxPay sends replies using the Send Message API.

The WhatsApp layer is stateless from FluxPay's perspective — all conversation state is stored in MongoDB, keyed by the user's WhatsApp phone number.

### Webhook Handler

Receives and validates incoming HTTP POST requests from Meta. Responsibilities:
- Verify the `X-Hub-Signature-256` signature on every request
- Respond with `200 OK` within Meta's timeout window
- Extract message payloads and dispatch them to the Message Handler

### Message Handler (Conversation State Machine)

The core of the bot. Maintains each user's conversation state and routes messages to the correct handler based on context.

**States:**

```
UNREGISTERED
  └─► AWAITING_NAME
        └─► AWAITING_COUNTRY
              └─► AWAITING_VERIFICATION
                    └─► AWAITING_PIN_SETUP
                          └─► REGISTERED (main menu)
                                ├─► SEND_MONEY (sub-flow)
                                ├─► DEPOSIT (sub-flow)
                                └─► WITHDRAW (sub-flow)
```

Each state transition is persisted to MongoDB so the bot can resume after restarts or message delivery delays.

### Payment Orchestrator

Handles the bridge between off-chain logic and on-chain execution.

**Responsibilities:**
- Build Stellar transactions invoking Soroban contract functions
- Sign transactions with the appropriate authorisation
- Submit transactions to the Stellar RPC endpoint
- Poll for confirmation and update internal transaction state
- Retry failed submissions up to a configured limit

### MongoDB

Stores all off-chain state.

**Collections:**

| Collection | Purpose |
|---|---|
| `users` | Account details, verification status, PIN hash, country, currency preference |
| `wallets` | Stellar public key, associated user, balance cache, active/frozen status |
| `transactions` | Payment records, status state machine, Stellar transaction hash, bank details |
| `sessions` | Conversation state keyed by WhatsApp number |

### Soroban Contracts (Rust)

The on-chain layer. Two contracts are planned:

**Payment Contract**
- Accepts payment instructions (from, to, token, amount)
- Validates caller authorisation via `require_auth`
- Executes the token transfer on the Stellar ledger
- Emits `payment_initiated` and `payment_completed` events
- Returns a unique payment reference

**Settlement Contract**
- Records settlement obligations after payment confirmation
- Tracks settlement status (pending → processing → settled)
- Emits settlement events for reconciliation
- Restricted to authorised settlement operators

Contract function signatures and event schemas are documented in [smart-contracts.md](smart-contracts.md).

---

## Data Flow — Sending Money

```
User (WhatsApp)
    │
    │  "Send $20 to +234..."
    ▼
Webhook Handler  ──validates signature──►  Message Handler
                                                │
                                          checks state: REGISTERED
                                                │
                                          prompts for PIN
                                                │
                                          User enters PIN ──► PIN verified
                                                │
                                          Payment Orchestrator
                                                │
                                     builds Stellar tx
                                     invokes Payment Contract
                                                │
                                     submits to Stellar RPC
                                                │
                                     polls for confirmation (3–5s)
                                                │
                                     tx confirmed ──► updates MongoDB
                                                │
                                     WhatsApp notification to sender + recipient
```

---

## Technology Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Blockchain | Stellar | 3–5s finality, sub-cent fees, native asset support, Soroban smart contracts |
| Smart contracts | Soroban / Rust | Native Stellar contract platform; Rust provides memory safety and performance |
| User interface | WhatsApp Business API | 2B+ users; zero app installation; accessible to users with feature phones |
| Backend | Node.js + TypeScript | Strong ecosystem for HTTP/webhook services; TypeScript prevents class of runtime errors |
| Database | MongoDB | Flexible schema suits evolving conversation state and transaction models |

---

## Directory Structure

```
fluxpay/
├── packages/
│   ├── contracts/
│   │   ├── payment/
│   │   │   ├── Cargo.toml
│   │   │   └── src/
│   │   │       └── lib.rs
│   │   └── settlement/
│   │       ├── Cargo.toml
│   │       └── src/
│   │           └── lib.rs
│   └── backend/
│       ├── src/
│       │   ├── config/
│       │   │   └── database.ts
│       │   ├── models/
│       │   │   ├── User.ts
│       │   │   ├── Transaction.ts
│       │   │   ├── Wallet.ts
│       │   │   └── Session.ts
│       │   ├── services/
│       │   │   ├── StellarService.ts
│       │   │   ├── ContractService.ts
│       │   │   └── WhatsAppService.ts
│       │   ├── handlers/
│       │   │   ├── MessageHandler.ts
│       │   │   └── WebhookHandler.ts
│       │   ├── utils/
│       │   │   └── logger.ts
│       │   └── index.ts
│       ├── package.json
│       └── tsconfig.json
├── docs/
├── .env.example
├── CONTRIBUTING.md
├── LICENSE
├── README.md
├── SECURITY.md
└── Cargo.toml              # Workspace Cargo file for contracts
```

---

## Evolution

This architecture is a planned starting point. Specific implementation details — PIN storage (bcrypt), session TTLs, rate limiting, webhook retry handling, fiat provider integration — will be documented as each component is built.
