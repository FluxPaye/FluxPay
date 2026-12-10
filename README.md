# FluxPay

### Cross-Border Payments via WhatsApp, Powered by Stellar

**FluxPay** is an open-source Web3 payments platform that lets users send money across borders directly from WhatsApp. It is built on the Stellar blockchain — payments are executed and settled through Soroban smart contracts, while the WhatsApp Business API provides a familiar, zero-install interface for end users.

> Send money anywhere. No app download. No crypto knowledge required. Just WhatsApp.

---

## What It Does

A user in the US opens WhatsApp, messages FluxPay, and sends money to a contact in Nigeria. The recipient receives a WhatsApp notification and can withdraw to their bank account. The settlement happens on Stellar in seconds, at a fraction of the cost of traditional remittance services.

**Core capabilities:**

- **Cross-border transfers** — peer-to-peer payments between users in different countries
- **Stablecoin wallet** — on-chain wallet holding USDC and XLM on Stellar
- **Bank on/off-ramp** — deposit from and withdraw to traditional bank accounts
- **WhatsApp-native UX** — the entire user journey runs inside WhatsApp; no app installation needed
- **Blockchain settlement** — every payment is settled via a Soroban smart contract on Stellar

---

## Why Stellar

Stellar is purpose-built for payments and asset transfers. It offers:

- **3–5 second finality** — payments confirm fast enough to feel instant
- **Low fees** — fractions of a cent per transaction
- **Native asset support** — USDC, XLM, and custom tokens without wrapping
- **Soroban** — a production-ready smart contract platform for programmable payment logic
- **Built-in DEX** — on-chain liquidity for currency conversion

---

## Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Blockchain | Stellar | Payment finality and asset management |
| Smart Contracts | Soroban (Rust) | On-chain payment and settlement logic |
| Messaging | WhatsApp Business API | User interface and notifications |
| Backend | Node.js + TypeScript | Bot logic, API layer, payment orchestration |
| Database | MongoDB | User accounts, transaction state, session management |
| ODM | Mongoose | MongoDB schema and query layer |
| HTTP Client | Axios | External API communication |
| Logging | Winston | Structured application logging |

---

## Prerequisites

**For smart contract development:**

- [Rust](https://rustup.rs) (stable, 1.74+)
- [Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/stellar-cli)

```bash
rustup target add wasm32-unknown-unknown
```

**For the backend/bot:**

- [Node.js](https://nodejs.org) 18+
- [pnpm](https://pnpm.io) (or npm / yarn)
- MongoDB 6+ (local or Atlas)

**Accounts and credentials:**

- WhatsApp Business API access (Meta Developer account + approved phone number)
- Stellar testnet account (see [docs/development.md](docs/development.md))

---

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/FluxPaye/fluxpay.git
cd fluxpay
```

### 2. Install dependencies

```bash
cd packages/backend
npm install
```

### 3. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` with your credentials. See `.env.example` for every required variable and its description.

### 4. Build the backend

```bash
cd packages/backend
npm run build
```

### 5. Build smart contracts

```bash
cargo build --target wasm32-unknown-unknown --release
```

### 6. Run the bot locally

```bash
cd packages/backend
npm run dev
```

For production:

```bash
cd packages/backend
npm start
```

> Full setup instructions — including WhatsApp webhook configuration, MongoDB setup, and Stellar testnet account creation — are in [docs/development.md](docs/development.md).

---

## Architecture

FluxPay combines an off-chain bot (WhatsApp ↔ backend ↔ database) with an on-chain settlement layer (Soroban contracts on Stellar).

```
┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐
│   WhatsApp       │     │   FluxPay        │     │   Stellar        │
│   Business API   │◄───►│   Backend        │◄───►│   Network        │
└──────────────────┘     └────────┬─────────┘     └──────────────────┘
                                  │                        │
                         ┌────────▼─────────┐    ┌────────▼─────────┐
                         │   MongoDB        │    │   Soroban        │
                         │   Database       │    │   Contracts      │
                         └──────────────────┘    └──────────────────┘
```

| Component | Description |
|---|---|
| **WhatsApp Business API** | Delivers and receives messages; FluxPay registers a webhook to receive incoming messages |
| **FluxPay Backend** | Node.js/TypeScript service — parses user messages, manages conversation state, calls Stellar |
| **MongoDB** | Stores user accounts, wallet references, transaction records, and session state |
| **Soroban Contracts** | Rust smart contracts on Stellar — execute and settle payments on-chain |
| **Stellar Network** | Provides consensus, asset management, and transaction finality |

Full architecture details are in [docs/architecture.md](docs/architecture.md).

---

## User Flows

### Registration and wallet setup

1. User messages the FluxPay WhatsApp number.
2. Bot requests name, country, and email.
3. Verification code sent and confirmed via WhatsApp.
4. User sets a 4–6 digit security PIN.
5. Backend creates a Stellar wallet via the Payment Contract.
6. User is ready to send and receive money.

### Sending money

1. User selects **Send Money** from the bot menu.
2. Enters recipient's WhatsApp number, amount, and currency.
3. Enters PIN to authorise.
4. Backend builds and submits a Stellar transaction invoking the Payment Contract.
5. Both sender and recipient receive WhatsApp confirmations when the transaction confirms on-chain.

### Bank withdrawal

1. User selects **Withdraw to Bank**.
2. Enters amount and bank account details.
3. Enters PIN to authorise.
4. Settlement Contract records the obligation; fiat payout is initiated via the configured provider.
5. User receives confirmation when the bank transfer completes.

Full flow diagrams are in [docs/payment-flows.md](docs/payment-flows.md).

---

## Project Structure

```
fluxpay/
├── packages/
│   ├── contracts/               # Soroban smart contracts (Rust)
│   │   ├── payment/             # Payment execution contract
│   │   │   ├── Cargo.toml
│   │   │   └── src/lib.rs
│   │   └── settlement/          # Settlement tracking contract
│   │       ├── Cargo.toml
│   │       └── src/lib.rs
│   └── backend/                 # Node.js / TypeScript bot and API
│       ├── src/
│       │   ├── config/
│       │   │   └── database.ts  # MongoDB connection
│       │   ├── models/
│       │   │   ├── User.ts      # User schema
│       │   │   ├── Wallet.ts    # Wallet schema
│       │   │   ├── Transaction.ts # Transaction schema
│       │   │   └── Session.ts   # Conversation state schema
│       │   ├── services/
│       │   │   ├── StellarService.ts   # Stellar RPC and transaction building
│       │   │   ├── ContractService.ts  # Soroban contract invocation
│       │   │   └── WhatsAppService.ts  # WhatsApp Business API
│       │   ├── handlers/
│       │   │   ├── WebhookHandler.ts   # Webhook verification and dispatch
│       │   │   └── MessageHandler.ts   # Conversation state machine
│       │   ├── utils/
│       │   │   └── logger.ts    # Winston structured logging
│       │   └── index.ts         # Application entry point
│       ├── package.json
│       └── tsconfig.json
├── docs/                        # Documentation
├── Cargo.toml                   # Rust workspace root
├── .env.example
├── CONTRIBUTING.md
├── LICENSE
├── README.md
└── SECURITY.md
```

---

## Smart Contract Deployments

| Network | Contract | Address | Explorer | Status |
|---|---|---|---|---|
| Stellar Testnet | Payment Contract | `CCQDZSMZFW5DMA4ZEL7KVKVAM52PCNEPY3IQUU35FHJGRLL7NRH4RTXQ` | [View](https://stellar.expert/explorer/testnet/contract/CCQDZSMZFW5DMA4ZEL7KVKVAM52PCNEPY3IQUU35FHJGRLL7NRH4RTXQ) | ✅ Deployed |
| Stellar Testnet | Settlement Contract | `CAQFEFUO47QGF7F5V2HHFNOAQXCVUBFJETSAFIZ2PFS5WQZ7USTXQF3I` | [View](https://stellar.expert/explorer/testnet/contract/CAQFEFUO47QGF7F5V2HHFNOAQXCVUBFJETSAFIZ2PFS5WQZ7USTXQF3I) | ✅ Deployed |
| Stellar Mainnet | Payment Contract | _Pending_ | — | Not deployed |
| Stellar Mainnet | Settlement Contract | _Pending_ | — | Not deployed |

Testnet contracts are live. Mainnet deployment will follow a formal security audit.

Smart contract details are in [docs/smart-contracts.md](docs/smart-contracts.md).

---

## Development Status

**Status: Early development**

| Component | Status |
|---|---|
| Project architecture | Planned |
| Repository structure | Initial setup |
| Soroban smart contracts | ✅ Implemented and deployed to testnet |
| Stellar integration (StellarService) | Not started |
| WhatsApp bot and webhook handler | Not started |
| MongoDB models | Not started |
| Backend API layer | Not started |
| Automated tests | Not started |
| Testnet deployment | ✅ Deployed |
| Mainnet deployment | Not deployed |

---

## Roadmap

### Phase 1 — Foundation

- [ ] Establish project and repository structure
- [ ] Configure Rust and Soroban tooling
- [ ] Configure Node.js / TypeScript project
- [ ] Set up MongoDB models (User, Transaction, Wallet)
- [ ] Document development standards and contribution guidelines

### Phase 2 — Smart Contracts

- [ ] Design Payment Contract interface
- [ ] Design Settlement Contract interface
- [ ] Implement and unit test both contracts
- [ ] Deploy contracts to Stellar Testnet
- [ ] Document deployed contract addresses

### Phase 3 — Bot and Backend

- [ ] Implement WhatsApp webhook handler
- [ ] Implement conversation state machine (registration, send, receive, withdraw)
- [ ] Implement StellarService (account creation, transaction building and submission)
- [ ] Implement ContractService (Payment and Settlement contract invocation)
- [ ] Implement PIN authentication flow

### Phase 4 — Bank Integration and Settlement

- [ ] Integrate fiat on/off-ramp provider
- [ ] Implement deposit and withdrawal flows
- [ ] Implement Settlement Engine
- [ ] End-to-end testnet integration testing

### Phase 5 — Security, Testing, and Launch

- [ ] Comprehensive security review
- [ ] Smart contract audit
- [ ] Mainnet deployment
- [ ] Public contribution opportunities opened
- [ ] Full documentation published

---

## Security

Security is a first-class requirement. See [SECURITY.md](SECURITY.md) for the full policy, vulnerability reporting process, and audit status.

Summary of practices:
- PIN-based transaction authorisation
- `require_auth` on all privileged Soroban contract functions
- No secrets committed to the repository (see `.env.example`)
- Checked integer arithmetic in contracts
- Wallet freeze capability for incident response
- Responsible disclosure process via GitHub private advisory

**No formal audit has been conducted.** Audit status will be reported accurately when one is completed.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contribution guide — fork/PR workflow, commit conventions, code style, and how to run checks.

Good-first-issue candidates will be labelled [`good first issue`](https://github.com/FluxPaye/fluxpay/labels/good%20first%20issue) with scoped tasks, relevant file paths, and clear acceptance criteria.

---

## License

This project is licensed under the **MIT License**. See [LICENSE](LICENSE) for the full text.

---

**FluxPay — Cross-Border Payments via WhatsApp, Settled on Stellar.**
