# Contributing to FluxPay

Thank you for your interest in contributing. FluxPay is built in the open and community contributions are essential to its development.

Please read this document before opening issues or submitting pull requests.

---

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [How to Contribute](#how-to-contribute)
  - [Reporting Bugs](#reporting-bugs)
  - [Proposing Changes](#proposing-changes)
  - [Submitting a Pull Request](#submitting-a-pull-request)
- [Updating the Changelog](#updating-the-changelog)
- [Running Checks](#running-checks)
- [Commit Message Guidelines](#commit-message-guidelines)
- [Code Style](#code-style)
- [Review Process](#review-process)
- [Good First Issues](#good-first-issues)

---

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating you agree to uphold its standards. Report unacceptable behaviour to the maintainers via a private GitHub message.

---

## Getting Started

Before contributing, make sure your local environment is working. See [docs/development.md](docs/development.md) for a full setup guide covering Rust, the Stellar CLI, Node.js, and MongoDB.

Quick check:

```bash
rustc --version       # 1.74+
cargo --version
stellar --version
node --version        # 18+
pnpm --version
```

---

## How to Contribute

### Reporting Bugs

1. Search [existing issues](https://github.com/your-org/fluxpay/issues) to avoid duplicates.
2. If the bug is new, open an issue using the **Bug Report** template.
3. Include: a specific title, steps to reproduce, expected vs. actual behaviour, relevant logs, and your environment (OS, Node.js version, Rust version).

### Proposing Changes

For non-trivial changes, open a **Feature Request** issue before writing code. This prevents wasted effort and aligns the work with the roadmap.

Small fixes (typos, documentation, obvious bugs) can go straight to a pull request.

### Submitting a Pull Request

1. **Fork** the repository and create a branch from `main`:

   ```bash
   git checkout -b feat/your-feature-name
   ```

2. **Make your changes.** Keep each commit focused on one logical change.

3. **Run all checks** before pushing (see [Running Checks](#running-checks)).

4. **Push** your branch and open a pull request against `main`.

5. Fill in the pull request template:
   - What the change does
   - Why it is needed
   - How to test it
   - Relevant issue numbers (`Closes #123`)

---

## Updating the Changelog

**Any pull request that adds or changes user-facing behaviour must include an
update to the `[Unreleased]` section of [`CHANGELOG.md`](CHANGELOG.md).**

This applies to new features, bug fixes, security patches, breaking changes,
and deprecations. It does not apply to purely internal changes with no
observable effect (e.g. renaming a local variable, reorganising test helpers).

### How to update it

1. Open `CHANGELOG.md`.
2. Under `## [Unreleased]`, find or add the appropriate category:
   `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, or `Security`.
3. Add a concise bullet describing what changed and why it matters to a user
   or integrator. Use plain language — imagine reading it after the fact
   without knowing the PR context.

**Good example:**
```
### Fixed
- WhatsApp webhook handler now returns HTTP 200 before processing the message
  payload, preventing Meta's delivery retry storm on slow responses.
```

**Too vague:**
```
### Fixed
- Fixed a bug in the webhook handler.
```

4. Include the changelog diff in your pull request alongside the code change.
   A PR that changes user-facing behaviour without a changelog update will be
   asked to add one before it is merged.

For the versioning policy and release tagging process, see
[docs/development.md § Versioning Policy](docs/development.md#versioning-policy).

---

## Running Checks

Run all of these before every pull request:

**Smart contracts (Rust):**

```bash
cargo check
cargo clippy -- -D warnings
cargo fmt --check
cargo test
```

Auto-format:

```bash
cargo fmt
```

**Backend (TypeScript):**

```bash
pnpm typecheck
pnpm lint
pnpm test
```

Pull requests that fail any of these checks will not be merged.

---

## Commit Message Guidelines

Use [Conventional Commits](https://www.conventionalcommits.org/) format:

```
<type>(<scope>): <short summary>
```

**Types:**

| Type | Use for |
|---|---|
| `feat` | New features |
| `fix` | Bug fixes |
| `docs` | Documentation only |
| `refactor` | Code changes that are not features or fixes |
| `test` | Adding or updating tests |
| `chore` | Build process, tooling, dependency updates |
| `security` | Security-related changes |

**Scopes:** `contracts`, `bot`, `api`, `models`, `stellar`, `whatsapp`, `docs`

**Examples:**

```
feat(contracts): implement pay() entrypoint on payment contract
fix(bot): handle PIN timeout correctly in send-money flow
docs(api): add withdrawal endpoint reference
chore(deps): update stellar-sdk to 11.3.0
```

Keep the summary under 72 characters.

---

## Code Style

### Rust (smart contracts)

- Must pass `cargo fmt` and `cargo clippy -- -D warnings`.
- Avoid `unwrap()` in production code paths — use `?` or explicit error handling.
- Document public functions and types with `///` doc comments.
- Use checked arithmetic for all financial calculations.

### TypeScript (backend)

- Strict TypeScript (`"strict": true` in `tsconfig.json`).
- No `any` types in production code.
- Use `async/await` over raw promise chains.
- Document exported functions and classes with JSDoc.
- Handle all error paths explicitly — do not silently swallow errors.

---

## Review Process

- All changes require at least one maintainer approval before merging.
- Reviewers check for correctness, test coverage, style, and security.
- Smart contract changes receive additional scrutiny for `require_auth` usage, integer overflow, and reentrancy.
- Maintainers may request changes or close contributions that do not fit the project direction. This is not personal — it reflects technical or scope constraints.

---

## Good First Issues

Issues labelled [`good first issue`](https://github.com/your-org/fluxpay/labels/good%20first%20issue) are intentionally scoped and fully documented. Each includes:

- Background context
- Relevant file paths and modules
- Clear acceptance criteria
- Setup steps

Comment on the issue before beginning work so we can confirm it is still open and answer any questions.

**Areas we welcome help with:**

- Rust / Soroban smart contract development
- Stellar SDK integration (TypeScript)
- WhatsApp bot conversation flows
- MongoDB model design
- Testing (unit, integration, testnet)
- Security review
- Documentation

---

If you have questions not covered here, open a Discussion on GitHub or reach out to the maintainers.
