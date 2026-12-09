# Security Policy

## Supported Versions

FluxPay is currently in early development. No production version has been released.

| Version | Supported |
|---|---|
| `main` branch | Yes — active development |
| Any tagged release | None yet |

---

## Reporting a Vulnerability

**Do not report security vulnerabilities through public GitHub issues.**

Open a [private security advisory](https://github.com/your-org/fluxpay/security/advisories/new) on GitHub. This keeps details confidential until a fix is ready.

Include in your report:

- A clear description of the vulnerability
- The component affected (smart contract, bot, API, database)
- Steps to reproduce
- Potential impact (funds at risk, unauthorised access, user data exposure)
- Any suggested remediation

We will acknowledge receipt within **48 hours** and provide an initial assessment within **5 business days**. We will credit you in the fix unless you prefer anonymity.

---

## Security Architecture

FluxPay handles financial transactions and user identity. The following practices are requirements, not aspirations.

### Smart Contracts (Soroban)

- **`require_auth`** — all privileged operations enforce caller authorisation via Soroban's native auth mechanism; no custom auth logic substitutes for this.
- **Checked arithmetic** — all financial calculations use Rust's checked integer operations to prevent overflow.
- **No secrets on-chain** — private keys, seed phrases, and API credentials are never stored in contract state or emitted in events.
- **Minimal surface area** — contracts expose only the functions required for the product.
- **Pause mechanism** — contracts include an admin-controlled pause to halt operations during an incident.
- **Upgrade path** — contract upgrades require admin authorisation; the upgrade mechanism is documented and auditable.

### Backend / Bot

- **PIN authentication** — all transactions require the user to enter a PIN; PINs are hashed with bcrypt and never stored in plaintext.
- **Webhook signature verification** — every incoming WhatsApp payload is verified against `X-Hub-Signature-256` using the app secret before processing.
- **No secrets committed** — API keys, access tokens, private keys, and seed phrases are stored in environment variables. See `.env.example` for the full list; none contain real credentials.
- **Session timeouts** — conversation sessions expire after inactivity to limit replay risk.
- **Wallet freeze** — wallets can be frozen immediately in response to a security incident, blocking all outbound transactions.
- **Account lockout** — accounts are locked after 5 consecutive failed PIN attempts.

### Data

- **Minimal data collection** — only the data needed to operate the service is stored.
- **No private keys in the database** — Stellar signing keys are managed outside MongoDB.
- **Audit logging** — all transaction and authentication events are logged with Winston for incident investigation.

---

## Audit Status

**No formal security audit has been conducted.**

FluxPay is in early development and no contracts are deployed to any production network. This section will be updated accurately when an audit is completed. We will never claim an audit that has not taken place.

Completed audit reports will be published in `docs/audits/` and referenced here.

---

## Known Limitations

This section will be updated as contracts and the backend are implemented. Anticipated areas:

- **Stellar finality dependency** — settlement relies on Stellar's consensus mechanism; network disruptions delay confirmation.
- **Fiat provider trust** — crypto-to-fiat settlement depends on the reliability and regulatory standing of the configured provider.
- **WhatsApp delivery** — message delivery depends on Meta's infrastructure; delays can affect time-sensitive flows.
- **Initial admin-controlled upgrades** — contract upgrade governance is admin-controlled in the initial release.

---

## Responsible Disclosure

We ask security researchers to:

1. Report issues privately before any public disclosure.
2. Allow reasonable time for a fix before disclosure.
3. Not exploit a vulnerability beyond what is necessary to demonstrate it.

We commit to:

1. Acknowledge reports promptly.
2. Work toward a fix as quickly as severity warrants.
3. Notify the reporter when the fix is released.
4. Credit researchers in release notes unless anonymity is requested.
