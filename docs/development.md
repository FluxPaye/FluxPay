# Development Setup Guide

This guide covers setting up a full FluxPay development environment: Rust/Soroban for smart contracts, and Node.js/TypeScript for the backend bot.

---

## Prerequisites

### Smart contracts (Rust + Soroban)

| Tool | Version | Install |
|---|---|---|
| Rust | 1.74+ stable | [rustup.rs](https://rustup.rs) |
| Stellar CLI | Latest | See below |

```bash
# Install Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Add the Soroban WASM compile target
rustup target add wasm32-unknown-unknown

# Install the Stellar CLI
cargo install --locked stellar-cli --features opt

# Verify
rustc --version
cargo --version
stellar --version
```

### Backend (Node.js)

| Tool | Version | Install |
|---|---|---|
| Node.js | 18+ | [nodejs.org](https://nodejs.org) |
| pnpm | Latest | `npm install -g pnpm` |
| MongoDB | 6+ | [mongodb.com](https://www.mongodb.com/try/download/community) or use Atlas |

### Accounts and credentials

- **WhatsApp Business API** — requires a Meta Developer account with an approved WhatsApp Business phone number. See [Meta's setup guide](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started).
- **Stellar testnet account** — created below.

---

## Repository Setup

### 1. Clone

```bash
git clone https://github.com/your-org/fluxpay.git
cd fluxpay
```

### 2. Install backend dependencies

```bash
cd packages/backend
npm install
```

### 3. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` and fill in every variable. See the descriptions in `.env.example`. The minimum required to run locally:

```bash
# MongoDB
MONGODB_URI=mongodb://localhost:27017/fluxpay

# Stellar
STELLAR_NETWORK=testnet
STELLAR_RPC_URL=https://soroban-testnet.stellar.org
STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
STELLAR_PUBLIC_KEY=<your testnet public key>
STELLAR_SECRET_KEY=<your testnet secret key>

# WhatsApp Business API
WHATSAPP_API_URL=https://graph.facebook.com
WHATSAPP_PHONE_NUMBER_ID=<your phone number ID>
WHATSAPP_ACCESS_TOKEN=<your access token>
WHATSAPP_WEBHOOK_VERIFY_TOKEN=<a string you choose>
```

---

## Stellar Testnet Account

If you do not have a testnet account:

```bash
# Generate a new key pair and store it in the Stellar CLI's local keystore
stellar keys generate --global my-testnet-key --network testnet

# Fund the account using Friendbot (testnet only — gives you 10,000 XLM)
stellar keys fund my-testnet-key --network testnet

# Show the public key
stellar keys address my-testnet-key
```

Copy the public key into `STELLAR_PUBLIC_KEY` in your `.env`, and retrieve the secret key from the CLI keystore for `STELLAR_SECRET_KEY`.

> **Warning:** Use a dedicated testnet account. Never use a mainnet account or a funded account for development.

---

## Running the Backend

### Development (hot reload)

```bash
cd packages/backend
npm run dev
```

### Production build

```bash
cd packages/backend
npm run build
npm start
```

TypeScript is compiled to `packages/backend/dist/`. The entry point is `packages/backend/src/index.ts`.

---

## WhatsApp Webhook Setup

The bot receives messages via a webhook. For local development you need a public HTTPS URL. Use [ngrok](https://ngrok.com) or a similar tunnelling tool:

```bash
ngrok http 3000
```

Copy the HTTPS URL ngrok provides. In the Meta Developer dashboard:

1. Go to your WhatsApp app → **Configuration**.
2. Set **Callback URL** to `<ngrok-url>/webhook`.
3. Set **Verify Token** to the value you put in `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
4. Click **Verify and Save**.

The webhook handler responds to the initial GET verification request automatically.

---

## Building Smart Contracts

```bash
# Build all contracts (debug)
cargo build --target wasm32-unknown-unknown

# Build all contracts (optimised, required for deployment)
cargo build --target wasm32-unknown-unknown --release
```

WASM output is written to `target/wasm32-unknown-unknown/release/`.

---

## Running Tests

### Smart contract tests

```bash
# All contract tests
cargo test

# Single contract
cargo test -p fluxpay-payment

# With output
cargo test -- --nocapture
```

### Backend tests

```bash
cd packages/backend
npm test
```

---

## Code Quality Checks

Run all of these before every pull request:

**Contracts (Rust):**

```bash
cargo check
cargo clippy -- -D warnings
cargo fmt --check
cargo fmt               # auto-format
```

**Backend (TypeScript):**

```bash
cd packages/backend
npm run lint
npm run typecheck
```

All checks run in CI and must pass before a pull request is merged.

---

## Deploying Contracts to Testnet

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

Both commands print a contract address. Add them to `.env`:

```bash
FLUXPAY_PAYMENT_CONTRACT_ADDRESS=<address>
FLUXPAY_SETTLEMENT_CONTRACT_ADDRESS=<address>
```

Verify contracts are live at [Stellar Expert (testnet)](https://stellar.expert/explorer/testnet).

---

## Troubleshooting

### `error: toolchain 'stable' is not installed`
```bash
rustup toolchain install stable && rustup default stable
```

### WASM target missing
```bash
rustup target add wasm32-unknown-unknown
```

### `Error: account not found` from Stellar CLI
```bash
stellar keys fund my-testnet-key --network testnet
```

### `transaction simulation failed`
- Confirm the account has XLM for fees
- Confirm `FLUXPAY_PAYMENT_CONTRACT_ADDRESS` matches the deployed contract
- Confirm `STELLAR_NETWORK` is set to `testnet`

### MongoDB connection refused
- Confirm `mongod` is running locally, or that your Atlas connection string is correct
- Check the URI in `.env` matches your MongoDB setup

### WhatsApp webhook returns 403
- Confirm `WHATSAPP_WEBHOOK_VERIFY_TOKEN` in `.env` matches the token set in the Meta dashboard
- Confirm the callback URL is correct and publicly reachable

---

## Useful Resources

- [Soroban documentation](https://developers.stellar.org/docs/build/smart-contracts/overview)
- [Stellar CLI reference](https://developers.stellar.org/docs/tools/developer-tools/stellar-cli)
- [Stellar Expert (testnet explorer)](https://stellar.expert/explorer/testnet)
- [WhatsApp Cloud API documentation](https://developers.facebook.com/docs/whatsapp/cloud-api)
- [Rust book](https://doc.rust-lang.org/book/)
- [Mongoose documentation](https://mongoosejs.com/docs/)

---

## Versioning Policy

FluxPay uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
(`MAJOR.MINOR.PATCH`) for all versioned components: the backend package
(`packages/backend/package.json`) and both Soroban contracts
(`packages/contracts/*/Cargo.toml`).

### When to bump each component

| Component | Bump when |
|---|---|
| **MAJOR** | A breaking change is introduced: a contract interface change that invalidates existing on-chain state, a backward-incompatible API change, or a database migration that cannot be run without downtime |
| **MINOR** | New user-facing functionality is added in a backward-compatible way: new bot command, new contract entrypoint, new API endpoint |
| **PATCH** | Backward-compatible bug fixes, security patches, dependency updates with no behavior change, documentation corrections |

All three packages share the same version number and are bumped together on
every release. If only one package changes, bump all of them anyway — keeping
them in sync makes it easy to identify which release a user is running.

### Keeping the changelog current

Every pull request that adds or changes user-facing behaviour **must** update
the `[Unreleased]` section in [`CHANGELOG.md`](../CHANGELOG.md). Use the
appropriate category:

| Category | Use for |
|---|---|
| `Added` | New features |
| `Changed` | Changes to existing behavior |
| `Deprecated` | Features that will be removed in a future release |
| `Removed` | Features removed in this release |
| `Fixed` | Bug fixes |
| `Security` | Vulnerability fixes — always include the CVE identifier if one exists |

### Tagging a release

1. Agree on the new version number following the rules above.
2. Update the version field in `packages/backend/package.json` and in both
   `packages/contracts/*/Cargo.toml`.
3. In `CHANGELOG.md`:
   - Rename `[Unreleased]` to `[X.Y.Z] — YYYY-MM-DD`.
   - Add a new empty `[Unreleased]` section at the top.
   - Update the comparison links at the bottom of the file.
4. Commit with:
   ```
   chore(release): bump version to X.Y.Z
   ```
5. Create an annotated Git tag and push it:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```
6. Create a GitHub Release from the tag and paste the changelog section for
   that version into the release notes.

> **Pre-1.0 note:** While the project is at `0.x.y`, minor-version bumps
> (`0.MINOR.0`) may contain breaking changes. This will be called out
> explicitly in the changelog entry and release notes.
