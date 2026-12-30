# API Reference

This document describes the planned REST API for FluxPay. The API provides programmatic access to the same payment functionality exposed through the WhatsApp bot — it is intended for developers building integrations on top of FluxPay.

**Status: Planned.** No implementation exists yet. This document defines the intended design.

---

## Base URL

| Environment | Base URL |
|---|---|
| Local development | `http://localhost:3000/v1` |
| Testnet | TBD |
| Production | TBD |

---

## Authentication

All endpoints (except the WhatsApp webhook) require a bearer token:

```
Authorization: Bearer <token>
```

The authentication mechanism (API keys or JWT) will be finalised during backend development.

---

## Common Response Format

**Success:**

```json
{
  "data": { ... },
  "meta": {
    "request_id": "req_01H..."
  }
}
```

**Error:**

```json
{
  "error": {
    "code": "INVALID_AMOUNT",
    "message": "Amount must be greater than zero.",
    "request_id": "req_01H..."
  }
}
```

---

## Endpoints

### Webhook

#### `GET /webhook`

WhatsApp webhook verification. Called by Meta when you save your webhook URL in the Developer dashboard.

**Query parameters:** `hub.mode`, `hub.verify_token`, `hub.challenge` (set by Meta)

**Response:** Returns `hub.challenge` on successful verification.

#### `POST /webhook`

Receives incoming WhatsApp messages and status updates from Meta.

**Headers:** `X-Hub-Signature-256` — HMAC-SHA256 signature; verified against `WHATSAPP_APP_SECRET`.

#### `POST /webhook/fiat`

Receives deposit outcome callbacks from the fiat provider. The handler resolves the referenced deposit transaction, credits USDC to the user's wallet when on-chain credit is configured, sends the `deposit_confirmed` or `deposit_failed` WhatsApp template to the user, and closes the conversation state.

**Headers:** `X-Fiat-Signature` — `sha256=<hex>` HMAC-SHA256 over the raw request bytes, verified against `FIAT_PROVIDER_WEBHOOK_SECRET`.

**Request body:**

```json
{
  "event": "deposit.confirmed",
  "reference": "dep_1a2b3c4d5e6f7080",
  "reason": "optional failure description — used with deposit.failed"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `event` | string | Yes | `deposit.confirmed` or `deposit.failed` |
| `reference` | string | Yes | FluxPay deposit reference shown to the user |
| `reason` | string | No | Failure reason for `deposit.failed`; logged server-side |

**Response:** `200 OK` immediately; the deposit is resolved asynchronously. Unknown references and replays of already-terminal deposits are logged and ignored (idempotent).

---

### Users

#### `POST /v1/users`

Create a new user account programmatically.

**Request body:**

```json
{
  "whatsapp_number": "+2348012345678",
  "first_name": "Ada",
  "last_name": "Obi",
  "country": "NG",
  "currency": "USDC"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `whatsapp_number` | string | Yes | E.164 format WhatsApp number |
| `first_name` | string | Yes | User's first name |
| `last_name` | string | Yes | User's last name |
| `country` | string | Yes | ISO 3166-1 alpha-2 country code |
| `currency` | string | Yes | Preferred currency: `USDC` or `XLM` |

**Response `201 Created`:**

```json
{
  "data": {
    "user_id": "usr_01H...",
    "whatsapp_number": "+2348012345678",
    "country": "NG",
    "is_verified": false,
    "created_at": "2024-11-01T12:00:00Z"
  }
}
```

#### `GET /v1/users/{user_id}`

Retrieve a user's account details.

**Response `200 OK`:**

```json
{
  "data": {
    "user_id": "usr_01H...",
    "whatsapp_number": "+2348012345678",
    "first_name": "Ada",
    "last_name": "Obi",
    "country": "NG",
    "currency": "USDC",
    "is_verified": true,
    "stellar_public_key": "GABC...XYZ",
    "created_at": "2024-11-01T12:00:00Z"
  }
}
```

---

### Wallets

#### `GET /v1/users/{user_id}/wallet`

Retrieve a user's wallet balances. Balance data is fetched live from the Stellar network.

**Response `200 OK`:**

```json
{
  "data": {
    "stellar_public_key": "GABC...XYZ",
    "balances": [
      { "asset": "USDC", "amount": "45.00" },
      { "asset": "XLM",  "amount": "12.50" }
    ],
    "is_active": true,
    "is_frozen": false
  }
}
```

---

### Payments

#### `POST /v1/payments`

Initiate a payment between two users.

**Request body:**

```json
{
  "from_user_id": "usr_01H...",
  "to_whatsapp_number": "+12025550123",
  "amount": "20.00",
  "currency": "USDC",
  "idempotency_key": "client-generated-unique-id"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `from_user_id` | string | Yes | Sender's FluxPay user ID |
| `to_whatsapp_number` | string | Yes | Recipient's WhatsApp number (E.164) |
| `amount` | string | Yes | Decimal amount |
| `currency` | string | Yes | Asset code: `USDC` or `XLM` |
| `idempotency_key` | string | Yes | Prevents duplicate submissions on retry |

**Response `201 Created`:**

```json
{
  "data": {
    "payment_ref": "pay_01H...",
    "status": "PENDING",
    "from_stellar_address": "GABC...XYZ",
    "to_stellar_address": "GDEF...ABC",
    "amount": "20.00",
    "currency": "USDC",
    "stellar_tx_hash": null,
    "created_at": "2024-11-01T12:00:00Z"
  }
}
```

**Error codes:**

| Code | HTTP status | Meaning |
|---|---|---|
| `INVALID_ADDRESS` | 400 | Stellar address is malformed |
| `INVALID_AMOUNT` | 400 | Amount is zero, negative, or malformed |
| `UNSUPPORTED_ASSET` | 400 | Currency not supported |
| `RECIPIENT_NOT_FOUND` | 404 | Recipient WhatsApp number not registered |
| `INSUFFICIENT_FUNDS` | 422 | Sender wallet balance too low |
| `DUPLICATE_PAYMENT` | 409 | Idempotency key already used for a different payment |
| `WALLET_FROZEN` | 403 | Sender wallet is frozen |

#### `GET /v1/payments/{payment_ref}`

Get the current status and details of a payment.

**Response `200 OK`:**

```json
{
  "data": {
    "payment_ref": "pay_01H...",
    "status": "CONFIRMED",
    "from_stellar_address": "GABC...XYZ",
    "to_stellar_address": "GDEF...ABC",
    "amount": "20.00",
    "currency": "USDC",
    "stellar_tx_hash": "a1b2c3d4...",
    "created_at": "2024-11-01T12:00:00Z",
    "confirmed_at": "2024-11-01T12:00:05Z"
  }
}
```

**Payment status values:**

| Status | Description |
|---|---|
| `PENDING` | Created; transaction not yet submitted |
| `SUBMITTED` | Submitted to Stellar; awaiting confirmation |
| `CONFIRMED` | Confirmed on-chain |
| `FAILED` | Failed or timed out |

#### `GET /v1/payments`

List payments for a user.

**Query parameters:**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `user_id` | string | — | Filter by user |
| `status` | string | — | Filter by status |
| `limit` | integer | 20 | Results per page (max 100) |
| `cursor` | string | — | Pagination cursor |

---

### Settlements

#### `GET /v1/settlements/{settlement_ref}`

Get the status of a fiat settlement obligation.

**Response `200 OK`:**

```json
{
  "data": {
    "settlement_ref": "set_01H...",
    "payment_ref": "pay_01H...",
    "status": "SETTLED",
    "amount": "50.00",
    "currency": "USDC",
    "fiat_amount": "50.00",
    "fiat_currency": "USD",
    "bank_reference": "TXN123456",
    "settled_at": "2024-11-01T12:01:30Z"
  }
}
```

**Settlement status values:**

| Status | Description |
|---|---|
| `PENDING` | Obligation recorded; payout not yet initiated |
| `PROCESSING` | Fiat payout in progress via external provider |
| `SETTLED` | Bank transfer complete |
| `FAILED` | Failed; operator review required |

---

### Notifications (WhatsApp templates)

Payment notifications are delivered as pre-approved WhatsApp template
messages covering payments and deposit outcomes; all four are fully specified
in [whatsapp-templates.md](whatsapp-templates.md).

#### `payment_sent_confirmation` — sent to the sender

Body: `Your payment of {{1}} {{2}} to {{3}} has been confirmed. Transaction reference: {{4}}. Keep this reference for any support enquiry.`

| Placeholder | Parameter | Type | Description |
|---|---|---|---|
| `{{1}}` | `amount` | string | Decimal amount, e.g. `20.00` |
| `{{2}}` | `currency` | string | Asset code: `USDC` or `XLM` |
| `{{3}}` | `recipientName` | string | Recipient's display name |
| `{{4}}` | `txReference` | string | FluxPay payment ref or Stellar tx hash |

#### `payment_received_notification` — sent to the recipient

Body: `You have received {{1}} {{2}} from {{3}}. It is now available in your FluxPay wallet.`

| Placeholder | Parameter | Type | Description |
|---|---|---|---|
| `{{1}}` | `amount` | string | Decimal amount, e.g. `20.00` |
| `{{2}}` | `currency` | string | Asset code: `USDC` or `XLM` |
| `{{3}}` | `senderName` | string | Sender's display name |

#### `deposit_confirmed` — sent when a deposit is credited

Body: `Your deposit of {{1}} {{2}} is confirmed and has been credited to your FluxPay wallet. Reference: {{3}}.`

| Placeholder | Parameter | Type | Description |
|---|---|---|---|
| `{{1}}` | `amount` | string | Decimal amount, e.g. `100.00` |
| `{{2}}` | `currency` | string | Asset code (`USDC`) |
| `{{3}}` | `reference` | string | FluxPay deposit reference (`dep_…`) |

#### `deposit_failed` — sent when a deposit fails or times out

Body: `We could not confirm your deposit of {{1}} {{2}}. Reference: {{3}}. If you already transferred funds, please contact support with this reference.`

| Placeholder | Parameter | Type | Description |
|---|---|---|---|
| `{{1}}` | `amount` | string | Decimal amount, e.g. `100.00` |
| `{{2}}` | `currency` | string | Asset code (`USDC`) |
| `{{3}}` | `reference` | string | FluxPay deposit reference (`dep_…`) |

Template names and language are configurable via `WHATSAPP_TEMPLATE_PAYMENT_SENT`, `WHATSAPP_TEMPLATE_PAYMENT_RECEIVED`, `WHATSAPP_TEMPLATE_DEPOSIT_CONFIRMED`, `WHATSAPP_TEMPLATE_DEPOSIT_FAILED`, and `WHATSAPP_TEMPLATE_LANGUAGE` (defaults: the names above and `en_US`).

---

## Rate Limiting

Rate limits will apply per authenticated account. Headers will follow standard conventions:

```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 99
X-RateLimit-Reset: 1700000000
```

---

## Related Documentation

- [Payment flows](payment-flows.md) — user journey diagrams for each scenario
- [Smart contracts](smart-contracts.md) — Soroban contract functions the API invokes
- [Architecture](architecture.md) — how the API layer fits into the overall system
- [WhatsApp templates](whatsapp-templates.md) — approved Meta message templates for payment notifications
