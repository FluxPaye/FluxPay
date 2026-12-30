# WhatsApp Message Templates

FluxPay sends its user notifications as pre-approved WhatsApp template
messages. Four templates exist: one to the **sender** and one to the
**recipient** when a Stellar payment is confirmed, and one each for a
confirmed and a failed/timed-out fiat deposit. All are fully specified in
[whatsapp-templates.md](whatsapp-templates.md).

Templates are required here because both notifications are asynchronous and
may be delivered hours after the user's last inbound message — outside the
24-hour customer-service window in which free-form messages are allowed.

Template names and language are configurable:

| Environment variable | Default | Purpose |
|---|---|---|
| `WHATSAPP_TEMPLATE_PAYMENT_SENT` | `payment_sent_confirmation` | Template sent to the sender |
| `WHATSAPP_TEMPLATE_PAYMENT_RECEIVED` | `payment_received_notification` | Template sent to the recipient |
| `WHATSAPP_TEMPLATE_DEPOSIT_CONFIRMED` | `deposit_confirmed` | Template sent when a deposit is credited |
| `WHATSAPP_TEMPLATE_DEPOSIT_FAILED` | `deposit_failed` | Template sent when a deposit fails or times out |
| `WHATSAPP_TEMPLATE_LANGUAGE` | `en_US` | BCP-47 code the templates are registered under |

---

## Template 1 — `payment_sent_confirmation`

Sent to the **sender** of a payment once the Stellar transaction is confirmed.

| Property | Value |
|---|---|
| Name | `payment_sent_confirmation` |
| Category | `UTILITY` |
| Language | `en_US` (US English) |
| Components | Body only — no header, buttons, or footer |

**Body text:**

```
Your payment of {{1}} {{2}} to {{3}} has been confirmed. Transaction reference: {{4}}. Keep this reference for any support enquiry.
```

Rendered example:

> Your payment of 20.00 USDC to Ada Obi has been confirmed. Transaction
> reference: pay_01HXY7…. Keep this reference for any support enquiry.

**Parameters (positional, in template order):**

| Placeholder | Parameter | Example |
|---|---|---|
| `{{1}}` | `amount` — decimal amount string | `20.00` |
| `{{2}}` | `currency` — asset code (`USDC`, `XLM`) | `USDC` |
| `{{3}}` | `recipientName` — recipient's display name | `Ada Obi` |
| `{{4}}` | `txReference` — FluxPay payment ref or Stellar tx hash | `pay_01HXY7…` |

Implemented by `WhatsAppService.sendPaymentConfirmation(to, params)`.

---

## Template 2 — `payment_received_notification`

Sent to the **recipient** of a payment once the Stellar transaction is
confirmed.

| Property | Value |
|---|---|
| Name | `payment_received_notification` |
| Category | `UTILITY` |
| Language | `en_US` (US English) |
| Components | Body only — no header, buttons, or footer |

**Body text:**

```
You have received {{1}} {{2}} from {{3}}. It is now available in your FluxPay wallet.
```

Rendered example:

> You have received 20.00 USDC from Chidi Nwosu. It is now available in your
> FluxPay wallet.

**Parameters (positional, in template order):**

| Placeholder | Parameter | Example |
|---|---|---|
| `{{1}}` | `amount` — decimal amount string | `20.00` |
| `{{2}}` | `currency` — asset code (`USDC`, `XLM`) | `USDC` |
| `{{3}}` | `senderName` — sender's display name | `Chidi Nwosu` |

Implemented by `WhatsAppService.sendPaymentReceived(to, params)`.

Deliberately no transaction reference is included in this template: the
recipient has no support workflow that needs it, and omitting it keeps the
template body short for low-end clients.

---

## Template 3 — `deposit_confirmed`

Sent to the **user** when a fiat deposit is confirmed by the provider and
USDC is credited to their wallet.

| Property | Value |
|---|---|
| Name | `deposit_confirmed` |
| Category | `UTILITY` |
| Language | `en_US` (US English) |
| Components | Body only — no header, buttons, or footer |

**Body text:**

```
Your deposit of {{1}} {{2}} is confirmed and has been credited to your FluxPay wallet. Reference: {{3}}.
```

Rendered example:

> Your deposit of 100.00 USDC is confirmed and has been credited to your
> FluxPay wallet. Reference: dep_1a2b3c4d5e6f7080.

**Parameters (positional, in template order):**

| Placeholder | Parameter | Example |
|---|---|---|
| `{{1}}` | `amount` — decimal amount string | `100.00` |
| `{{2}}` | `currency` — asset code (`USDC`) | `USDC` |
| `{{3}}` | `reference` — FluxPay deposit reference | `dep_1a2b3c4d…` |

Implemented by `WhatsAppService.sendDepositConfirmed(to, params)`.

---

## Template 4 — `deposit_failed`

Sent to the **user** when a deposit fails or times out (the virtual account
expired before funds arrived). The failure reason is logged server-side and
kept out of the template body; support reconciles individual cases by
reference.

| Property | Value |
|---|---|
| Name | `deposit_failed` |
| Category | `UTILITY` |
| Language | `en_US` (US English) |
| Components | Body only — no header, buttons, or footer |

**Body text:**

```
We could not confirm your deposit of {{1}} {{2}}. Reference: {{3}}. If you already transferred funds, please contact support with this reference.
```

**Parameters (positional, in template order):**

| Placeholder | Parameter | Example |
|---|---|---|
| `{{1}}` | `amount` — decimal amount string | `100.00` |
| `{{2}}` | `currency` — asset code (`USDC`) | `USDC` |
| `{{3}}` | `reference` — FluxPay deposit reference | `dep_1a2b3c4d…` |

Implemented by `WhatsAppService.sendDepositFailed(to, params)`.

---

## Registering the templates with Meta

Both templates must exist in the WhatsApp Business Account (WABA) before the
backend can send them. Registration is a one-time manual step performed by an
operator with access to the Meta Business Manager.

**Option A — Business Manager UI**

1. Open Meta Business Manager → Business settings → WhatsApp Manager.
2. Under *Message templates*, click **Create template**.
3. Enter the name, category `Utility`, and language `English (US)` from the
   tables above.
4. Paste the exact body text. Meta's editor auto-detects `{{1}}`-style
   variables and marks the template as parameterised.
5. Submit for review. Utility templates referencing payment status are
   typically approved within minutes to a few hours.

**Option B — Graph API (scriptable)**

```bash
curl -X POST "https://graph.facebook.com/v19.0/${WABA_ID}/message_templates" \
  -H "Authorization: Bearer ${WHATSAPP_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "payment_sent_confirmation",
    "category": "UTILITY",
    "language": "en_US",
    "components": [
      {
        "type": "BODY",
        "text": "Your payment of {{1}} {{2}} to {{3}} has been confirmed. Transaction reference: {{4}}. Keep this reference for any support enquiry."
      }
    ]
  }'
```

```bash
curl -X POST "https://graph.facebook.com/v19.0/${WABA_ID}/message_templates" \
  -H "Authorization: Bearer ${WHATSAPP_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "payment_received_notification",
    "category": "UTILITY",
    "language": "en_US",
    "components": [
      {
        "type": "BODY",
        "text": "You have received {{1}} {{2}} from {{3}}. It is now available in your FluxPay wallet."
      }
    ]
  }'
```

```bash
curl -X POST "https://graph.facebook.com/v19.0/${WABA_ID}/message_templates" \
  -H "Authorization: Bearer ${WHATSAPP_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "deposit_confirmed",
    "category": "UTILITY",
    "language": "en_US",
    "components": [
      {
        "type": "BODY",
        "text": "Your deposit of {{1}} {{2}} is confirmed and has been credited to your FluxPay wallet. Reference: {{3}}."
      }
    ]
  }'
```

```bash
curl -X POST "https://graph.facebook.com/v19.0/${WABA_ID}/message_templates" \
  -H "Authorization: Bearer ${WHATSAPP_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "deposit_failed",
    "category": "UTILITY",
    "language": "en_US",
    "components": [
      {
        "type": "BODY",
        "text": "We could not confirm your deposit of {{1}} {{2}}. Reference: {{3}}. If you already transferred funds, please contact support with this reference."
      }
    ]
  }'
```

`WABA_ID` is the WhatsApp Business Account ID shown in the Meta Developer
dashboard; the access token must carry the `whatsapp_business_messaging`
permission. Poll approval status with
`GET /v19.0/${WABA_ID}/message_templates?name=<template_name>` and confirm each
template reaches `status: APPROVED` before relying on it in production.

**Testnet / development**

Meta's test number and test-mode apps accept template sends to up to five
verified recipient numbers even while templates are pending or in
`PAUSED` state, which covers end-to-end backend testing on testnet. No
real funds move, and the Stellar confirmation that triggers the send comes
from the Soroban testnet poll loop in `StellarService`.

---

## Sending payloads the backend produces

`sendPaymentConfirmation('+2348012345678', …)` results in this Messages API
request body:

```json
{
  "messaging_product": "whatsapp",
  "to": "+2348012345678",
  "type": "template",
  "template": {
    "name": "payment_sent_confirmation",
    "language": { "code": "en_US" },
    "components": [
      {
        "type": "body",
        "parameters": [
          { "type": "text", "text": "20.00" },
          { "type": "text", "text": "USDC" },
          { "type": "text", "text": "Ada Obi" },
          { "type": "text", "text": "pay_01HXY7…" }
        ]
      }
    ]
  }
}
```

`sendPaymentReceived(...)` produces the same shape with the
`payment_received_notification` template name and three parameters
(amount, currency, sender name).

---

## Related documentation

- [API reference](api.md) — parameter tables mirrored under the notifications section
- [Payment flows](payment-flows.md) — where in the send-money journey each notification fires
- [Architecture](architecture.md) — where `WhatsAppService` sits in the backend
