# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **For contributors:** Add your changes to the `[Unreleased]` section under the
> appropriate category before submitting a pull request. See
> [CONTRIBUTING.md](CONTRIBUTING.md) for details.

---

## [Unreleased]

### In Progress

The following features are actively in development and will be included in
the next tagged release.

#### Backend — Bot and API

- WhatsApp webhook handler (`WebhookHandler.ts`) — verification handshake and
  inbound message dispatch
- Conversation state machine (`MessageHandler.ts`) — drives the registration,
  send-money, receive-money, and bank-withdrawal flows
- PIN authentication — 4–6 digit PIN creation, hashing with bcrypt, and
  validation on every payment action
- `StellarService` — Stellar account creation, balance queries, and
  transaction building and submission via `@stellar/stellar-sdk`
- `ContractService` — Soroban contract invocation for the Payment and
  Settlement contracts
- `WhatsAppService` — outbound message delivery and notification templates via
  the WhatsApp Business Cloud API

#### Data Layer

- `User` model — account schema with hashed PIN, country, WhatsApp number, and
  verification state
- `Wallet` model — Stellar public key, asset balances, and wallet status
- `Transaction` model — payment record with Stellar transaction hash, amount,
  currency, counterparty, and status
- `Session` model — conversation state keyed by WhatsApp sender ID

#### Testing

- Unit tests for Soroban smart contracts (`cargo test`)
- Backend unit and integration tests (`jest`)
- End-to-end testnet integration test suite

---

## [0.1.0] — 2024-12-01

Initial project scaffolding.

### Added

#### Repository and Governance

- Repository structure: Rust workspace for contracts, Node.js/TypeScript
  package for the backend, shared `docs/` directory
- MIT license
- `CODE_OF_CONDUCT.md` — Contributor Covenant v2.1
- `CONTRIBUTING.md` — fork/PR workflow, Conventional Commits guidelines,
  code-style rules, and running checks
- `SECURITY.md` — vulnerability disclosure process and audit status
- GitHub issue templates: bug report, feature request, and good first issue
- GitHub pull request template
- `CODEOWNERS` file
- `.env.example` documenting every required environment variable with
  descriptions

#### Smart Contracts (Soroban / Rust)

- `fluxpay-payment` contract (`packages/contracts/payment`) — initial
  implementation of the Payment Contract with on-chain wallet creation and
  `pay()` entrypoint; deployed to Stellar Testnet at
  `CCQDZSMZFW5DMA4ZEL7KVKVAM52PCNEPY3IQUU35FHJGRLL7NRH4RTXQ`
- `fluxpay-settlement` contract (`packages/contracts/settlement`) — initial
  implementation of the Settlement Contract for recording and tracking fiat
  payout obligations; deployed to Stellar Testnet at
  `CAQFEFUO47QGF7F5V2HHFNOAQXCVUBFJETSAFIZ2PFS5WQZ7USTXQF3I`
- Rust workspace root (`Cargo.toml`) with shared release profile: size
  optimisation (`opt-level = "z"`), `overflow-checks = true`, `panic = "abort"`,
  LTO enabled

#### Backend (Node.js / TypeScript)

- `packages/backend` project scaffolded with TypeScript 5.3, Express 4,
  Mongoose 8, `@stellar/stellar-sdk` 14, Winston structured logging, and
  `bcrypt` for PIN hashing
- `tsconfig.json` with strict mode enabled
- Logging utility (`src/utils/logger.ts`) using Winston with daily log rotation
- Application entry point (`src/index.ts`)
- Directory stubs for `config/`, `models/`, `services/`, and `handlers/`

#### Documentation

- `README.md` — project overview, architecture diagram, user flows, tech stack,
  prerequisites, getting-started guide, project structure, testnet contract
  addresses, development status table, and roadmap
- `docs/architecture.md` — component architecture and data flow
- `docs/api.md` — API reference
- `docs/development.md` — full local development setup guide (Rust/Soroban,
  Node.js, MongoDB, WhatsApp webhook via ngrok, Stellar testnet account
  creation, contract deployment)
- `docs/payment-flows.md` — registration, send-money, and withdrawal flow
  diagrams
- `docs/smart-contracts.md` — contract interface documentation

---

[Unreleased]: https://github.com/FluxPaye/fluxpay/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/FluxPaye/fluxpay/releases/tag/v0.1.0
