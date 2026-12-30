# FluxPay Documentation

This folder contains the technical documentation for FluxPay — a cross-border payments platform delivered through WhatsApp and settled on the Stellar blockchain.

| Document | Description |
|---|---|
| [architecture.md](architecture.md) | System architecture, component descriptions, conversation state machine, data flow |
| [development.md](development.md) | Developer setup — Rust, Stellar CLI, Node.js, MongoDB, WhatsApp webhook, build, test, deploy |
| [smart-contracts.md](smart-contracts.md) | Contract architecture, planned Soroban interfaces, deployment information |
| [payment-flows.md](payment-flows.md) | End-to-end WhatsApp user journeys — registration, send money, deposit, withdrawal |
| [api.md](api.md) | REST API reference — endpoints, request/response shapes, error codes |
| [whatsapp-templates.md](whatsapp-templates.md) | Approved Meta message templates for payment notifications — designs, registration payloads |

## Root-level documents

| Document | Description |
|---|---|
| [README.md](../README.md) | Project overview, quick start, roadmap |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Contribution guide — setup, PR workflow, commit conventions, code style |
| [SECURITY.md](../SECURITY.md) | Security policy, vulnerability reporting, audit status |
| [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | Community standards |
| [LICENSE](../LICENSE) | MIT License |
| [.env.example](../.env.example) | All required environment variables with descriptions |
