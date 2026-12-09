# Drips Wave Project Readiness & Acceptance Criteria

## Purpose

Use this checklist to assess whether a project is ready to apply for
inclusion in Drips Wave. It combines the project requirements specified
for this assessment with publicly available Drips guidance.

**Important:** Passing this checklist does not guarantee acceptance.
Drips and the relevant Wave organizers retain discretion over which
repositories are admitted. Confirm the current requirements for the
specific Wave before applying.

## 1. Mandatory project requirements

A project must satisfy **all** of the following to be considered
eligible under this checklist:

-   [ ] **It is a Web3 project.** The product must have a genuine
    blockchain or decentralized-application use case. Merely mentioning
    blockchain, accepting crypto payments, or using a wallet for
    ordinary authentication is not enough on its own.
-   [ ] **It has a live smart contract.** At least one production or
    publicly deployed contract must exist on a supported/public
    blockchain network.
-   [ ] **The live contract is verifiable.** Provide the network name,
    chain ID, contract address, deployment/transaction reference, and a
    block-explorer link. Where supported, the contract source code
    should be verified on the explorer.
-   [ ] **The contract is relevant to the product.** Explain what the
    deployed contract does and how the application uses or interacts
    with it.
-   [ ] **It has a public GitHub repository.** The repository must be
    accessible to reviewers and contributors.
-   [ ] **It is a real, functioning project.** The repository should
    contain meaningful implementation work, not only an idea, empty
    scaffold, or promotional landing page.
-   [ ] **It offers meaningful contribution opportunities.** There must
    be useful engineering work that external contributors can complete.

A testnet deployment alone does **not** satisfy the live-contract
requirement in this checklist. If the project only has a testnet
contract, mark it as not yet eligible and deploy to an appropriate live
network first.

## 2. Project quality and readiness

### Product and technical substance

-   [ ] The project's purpose, target users, and core use cases are
    clearly explained.
-   [ ] The Web3 component is central to the product and its purpose is
    understandable.
-   [ ] The deployed contract is connected to a real product workflow or
    clearly documented use case.
-   [ ] The project has a coherent architecture and meaningful source
    code.
-   [ ] The application can be run or tested using the documented
    instructions.
-   [ ] The repository does not contain committed secrets, private keys,
    seed phrases, or credentials.
-   [ ] The project includes appropriate tests for important application
    and contract behavior.
-   [ ] Contract risks and known limitations are documented; audits
    should be disclosed accurately and never claimed unless completed.

### Documentation

-   [ ] A clear README explains what the project does.
-   [ ] Setup instructions cover prerequisites, installation,
    configuration, and running the project.
-   [ ] Required environment variables are documented using a safe
    example file such as `.env.example`; no real secrets are included.
-   [ ] The architecture and major components are described.
-   [ ] Smart-contract documentation identifies the chain, contract
    address, explorer link, and purpose.
-   [ ] Contribution instructions explain how to report bugs, propose
    changes, run checks, and submit pull requests.
-   [ ] License and code ownership are clear.

### Contributor readiness

-   [ ] The repository accepts or clearly explains how to submit
    external contributions.
-   [ ] Issues are current, relevant, and actionable.
-   [ ] Issues are scoped so a contributor can understand what to
    change.
-   [ ] Issues include expected outcomes and acceptance criteria.
-   [ ] Labels help contributors identify area, priority, difficulty, or
    issue type.
-   [ ] Maintainers can review contributions and respond to questions.

## 3. Issue quality checklist

Drips' Issues Reviewer guidance evaluates issue quality across eight
dimensions. Use this as a preparation checklist for issues intended for
contributors:

  -----------------------------------------------------------------------
  Dimension                           Readiness check
  ----------------------------------- -----------------------------------
  Title specificity                   The title clearly describes the
                                      task; aim for at least five
                                      meaningful words.

  Context                             The description gives enough
                                      background; aim for at least 200
                                      characters.

  File paths                          Identify relevant files,
                                      directories, contracts, or modules
                                      where known.

  Scope                               Keep each issue focused on one
                                      coherent task.

  Setup steps                         Include commands, prerequisites, or
                                      reproduction steps needed to begin.

  Acceptance criteria                 State observable conditions that
                                      define completion.

  Labels                              Add relevant labels, such as bug,
                                      enhancement, contracts, frontend,
                                      backend, or good first issue.

  Milestone                           Associate the issue with a
                                      milestone or sprint when the
                                      project uses them.
  -----------------------------------------------------------------------

These are issue-quality checks, not additional formal project-admission
rules. Follow the current reviewer guide for its exact scoring and
thresholds.

## 4. Live contract evidence to include in the application

Provide the following information for every contract that is material to
the product:

  -----------------------------------------------------------------------
  Field                               Required information
  ----------------------------------- -----------------------------------
  Project name                        Public project name

  Network                             Mainnet/network where the contract
                                      is deployed

  Chain ID                            Numeric chain ID

  Contract address                    Public deployed address

  Explorer                            Direct block-explorer URL

  Deployment transaction              Transaction hash or deployment
                                      reference

  Verification                        Whether source code is verified on
                                      the explorer

  Contract purpose                    What the contract does in the
                                      product

  Application integration             Where/how the application calls or
                                      reads the contract

  Status                              Production, beta, or other accurate
                                      status
  -----------------------------------------------------------------------

Do not publish private keys, seed phrases, deployer credentials, API
secrets, or other sensitive deployment information.

## 5. Suggested application evidence pack

Prepare these links and materials before applying:

1.  Public GitHub repository.
2.  Live application URL, if available.
3.  Live contract address and block-explorer page.
4.  Deployment transaction link.
5.  README and setup documentation.
6.  Architecture or technical overview.
7.  Contribution guide.
8.  A curated set of well-written, uncompleted contributor issues.
9.  Test instructions and relevant test results.
10. A short explanation of why the project is relevant to the specific
    Drips Wave.

## 6. Final go/no-go decision

Treat the project as **not ready** if any mandatory item in Section 1 is
missing.

Treat it as **ready for application review** only when:

-   Every mandatory Web3 and live-contract requirement is met.
-   The contract deployment can be independently checked.
-   The public repository demonstrates a functioning, substantive
    project.
-   Documentation is sufficient for an external developer to get
    started.
-   There are meaningful, clearly scoped contribution opportunities.
-   The project fits the selected Wave's scope.

Readiness is not a promise of acceptance. The final decision rests with
Drips and the relevant Wave organizers.

## 7. Official Drips references

-   [Drips Wave Terms and
    Rules](https://docs.drips.network/wave/terms-and-rules/)
-   [Participating in a Wave (maintainer
    guidance)](https://docs.drips.network/wave/maintainers/participating-in-a-wave/)
-   [Drips Issues Reviewer
    Guide](https://experiments.drips.network/issues-reviewer/guide)

## Notes

This checklist is an internal project-screening document, not an
official Drips policy document. The Web3-project and live-contract
requirements are explicit criteria for this assessment. The remaining
readiness checks are practical preparation guidance based on the cited
Drips resources and general open-source project practices. Always check
the current rules of the specific Wave before submitting.
