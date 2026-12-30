# Data Processing Agreement (DRAFT)

**DRAFT. Not legal advice. This text needs legal review and sign-off by LUMINARA DIGITAL PTY LTD before anyone uses it.**

This draft is an internal working paper for business customers of Luminara Suite. It is not published on the website. It is not a contract until counsel and the company sign it.

## Parties

**Processor:** LUMINARA DIGITAL PTY LTD, ABN 90 693 125 281, Melbourne, Victoria, Australia. Founded 2025. Trading as Luminara Digital. The product is Luminara Suite.

Public pages currently describe the operator as LUMINARA DIGITAL PTY LTD (ABN 90 693 125 281), trading as Luminara Digital, Victoria 3128, Australia. The Melbourne wording in this draft matches the Play Store listing and this request. Counsel should confirm the address line before use.

**Customer:** the business customer named in the order or account that accepts this agreement. [TO CONFIRM: Customer legal name, ABN or equivalent, and notice address.]

Privacy contact already published: privacy@luminarasuite.com. Security contact already published: security@luminarasuite.com. Support: support@luminarasuite.com. Complaints: info@luminara.digital.

## 1. Roles

For personal information the Customer submits to Luminara Suite so the Processor can provide the service, the Customer is the APP entity or controller, and LUMINARA DIGITAL PTY LTD is the processor.

The Processor also handles some personal information as an APP entity in its own right, for account sign-in, billing, security, and support. The public privacy policy at https://www.luminarasuite.com/privacy describes that handling.

This draft follows the Privacy Act 1988 (Cth) and the Australian Privacy Principles (APPs). An optional GDPR Article 28 section is at the end. It applies only if the parties tick it.

## 2. Subject matter and duration

Subject matter: hosting and operating Luminara Suite for the Customer, including audits, chat, saved workspace content, client workspaces, and related APIs.

Duration: while the Customer account is active, and until deletion finishes as described in the privacy policy. [TO CONFIRM: any extra wind-down period after the account ends.]

## 3. Nature and purpose of processing

The Processor processes personal information only to:

- run audits, chat, brand memory, Sentinel, and client workspaces
- sign the Customer in, count the free daily allowance, and deliver a paid plan
- keep the service secure, limit abuse, and fix outages
- answer privacy, support, and security requests

The Processor does not sell personal information. The privacy policy says the Processor does not use it for cross-context behavioural advertising.

## 4. Types of personal information and data subjects

As listed on the privacy policy, this can include:

- account identifiers: Firebase user id, email, display name, or Telegram user id, name, username, language, and an optional photo URL
- content the Customer types or saves: business profile, domains, competitor names, chat messages, audit reports, brand memory, client workspaces, watchlists, and CMS settings
- plan and billing identifiers: plan id, expiry, Stripe checkout session id, Telegram Stars charge ids, TON order amount, memo, status, and transaction hash
- logs: Cloudflare request logs, and an IP address used in memory for abuse limits

Data subjects are the Customer's users and any people whose details the Customer puts into the product. [TO CONFIRM: whether Customer end-clients are in scope for a given order.]

The Processor does not store card numbers. Stripe processes card payments.

## 5. Processing instructions

The Processor will process personal information only on documented instructions from the Customer, including this agreement and the Customer's use of the product, unless Australian law requires otherwise. If law requires other processing, the Processor will tell the Customer unless that law forbids notice.

The Customer instructs the Processor to use the subprocessors listed in section 8.

## 6. Confidentiality

People who process Customer personal information for the Processor must be bound by confidentiality. [TO CONFIRM: the form of that duty for staff and contractors.]

## 7. Security measures

Only controls the repository and the public security page currently describe:

- Hosting on Cloudflare Workers. Data stored in Cloudflare D1, KV, R2, and Durable Objects.
- HTTPS, HTTP Strict Transport Security, and a Content Security Policy.
- Firebase Authentication for website accounts. Telegram accounts checked against Telegram signed launch data (HMAC-SHA256).
- API keys the Customer pastes stay on the device. Workspace sync encrypts those keys in the browser with AES-256-GCM, using PBKDF2-SHA-256 (100,000 iterations). If encryption fails, the keys are not uploaded. Other workspace content is stored as saved, without that encryption.
- Stripe processes card payments. The Processor does not store card numbers.
- Connected assistants use OAuth. The Processor stores hashes of access and refresh tokens, never the tokens. A connection lapses after 90 days without use.
- Selected actions go to a hash-chained audit log.
- When error reporting is switched on, sign-in headers, cookies, email, username, and IP address are removed before a report is sent to Sentry.
- Signed-in users can export and delete account data from Settings.
- Cloudflare D1 Time Travel can restore the database for 30 days. A deleted account is not restored from that backup unless the law requires it.

The security page does not claim any third-party security certification. This draft does not add one.

## 8. Subprocessors

The public list is https://www.luminarasuite.com/legal/subprocessors, last updated 26 November 2026 on that page. Same companies, in the same words:

| Company | What for | Data it receives |
| --- | --- | --- |
| Cloudflare | Hosting, the Worker, D1 database, KV, R2, Durable Objects, request logs, and the Workers AI backup model. | All account and workspace data we store, and request logs. |
| Google Firebase | Sign-in with email and password or Google. | Email, display name, and sign-in credentials. |
| Stripe | Card payments. | Card payment details. We keep only the plan id, expiry, and checkout session id. |
| Telegram | Mini App identity, Stars payments, and bot alerts. | Telegram user id, name, username, language, and Stars charge ids. |
| Resend | Account email: the welcome email, and the weekly report if you turn it on. | Email address, the name used in the greeting, and the email content. |
| Sentry | Error reports, when error reporting is switched on. | Error details, with sign-in headers, cookies, email, username, and IP address removed first. |
| Groq, NVIDIA NIM, Google Gemini, OpenRouter | AI models for audits and chat. | Prompts, URLs, page text, and the linked business profile. |
| Typesafe | Checking some answers. | Search result snippets and business names. Not your prompt. |
| Tavily, Exa, Firecrawl | Search and crawl evidence. | Search queries, URLs, and page text from the check you run. |
| DataForSEO | Keyword, search result, domain, and backlink research. | The keywords and domains you ask about. |
| Google PageSpeed Insights | Page speed checks. | The URL being checked. |
| The Open Network and Toncenter | Checking an on-chain payment, only when you pay with TON. | The payment amount, memo, and transaction hash. |

LanguageTool and Umami run only if the Customer turns them on. Ollama runs on a machine the Customer chooses. Those are not subprocessors of the hosted service unless the Customer configures them.

The privacy policy also names Ollama among model providers when a check or chat uses it. Ollama is Customer-chosen, as the subprocessor page says.

[TO CONFIRM: notice period before a new subprocessor is added.]
[TO CONFIRM: Customer objection process.]

## 9. Assistance with access, correction, and other requests

The privacy policy says a person may email info@luminara.digital to ask for access or correction, and may use Settings to export or delete an account.

If the Processor receives a request that belongs to the Customer, it will pass the request to the Customer and give reasonable help, taking into account the nature of the processing. [TO CONFIRM: response time.]

## 10. Breach notice

The privacy policy says: if the Processor learns of a personal-data breach that the law says it must report, it will tell affected users and regulators as the law requires, by account email or Telegram when it has that contact.

For Customer personal information processed under this agreement, the Processor will notify the Customer without undue delay after becoming aware of an eligible data breach that affects that information. [TO CONFIRM: hour or day limit, and the notice content.]

Notifiable Data Breaches duties under the Privacy Act 1988 stay with the party the Act names. [TO CONFIRM: which party notifies the OAIC when the Customer is the APP entity.]

## 11. Deletion or return at the end

The privacy policy says Settings can download a JSON export and delete the account. Deletion removes the live rows for the account, including workspaces, audits, public win pages, and saved fix state, and deletes a Firebase sign-in when there is one.

Records a payment partner must keep, and a public blockchain payment, stay. Spend totals with no content stay so provider invoices still add up, but the account id, project and run links are removed from them.

Cloudflare D1 Time Travel can restore the database for 30 days. The Processor does not restore a deleted account from that backup unless the law requires it.

Hosted Oracle chat sessions are kept in Durable Object storage with no set expiry. The privacy policy says deleting the account does not currently clear this storage. [TO CONFIRM: whether this DPA requires that store to be cleared, and how.]

[TO CONFIRM: return format if the Customer wants a copy other than the existing JSON export.]

## 12. Audits

[TO CONFIRM: whether the Customer may audit, how often, on what notice, and who pays.]

The Processor can give the Customer the public security page, the subprocessor list, and answers to reasonable written questions. [TO CONFIRM: any further report.]

## 13. International transfers

The privacy policy says some providers are outside Australia. The Processor discloses personal information to them only so they can do the step asked for, and takes reasonable steps so they handle it consistently with the APPs (APP 8).

[TO CONFIRM: country for each subprocessor. This draft does not invent those locations.]

Firebase Authentication holds email, password, and Google sign-in credentials for the luminara-suite project. [TO CONFIRM: Firebase region for production. An internal ADR mentions australia-southeast2. That is not stated on the public privacy page.]

## 14. Liability and order of documents

[TO CONFIRM: liability cap, and whether this DPA or the Terms of Service prevail on a conflict.]

Australian Consumer Law rights stay as the Terms already say.

## 15. Optional GDPR Article 28 terms

**Optional. These terms apply only if the parties write "GDPR Article 28 applies" in the order.**

If they apply, and the GDPR applies to the processing:

- The Customer is the controller. LUMINARA DIGITAL PTY LTD is the processor.
- The Processor processes personal data only on documented instructions from the Customer, including transfers, unless EU or Member State law requires otherwise.
- The Processor ensures people authorised to process the data are bound by confidentiality.
- The Processor takes the security measures in section 7.
- The Processor engages subprocessors only under section 8, and remains responsible for their processing.
- The Processor helps the Customer with data-subject requests, security, breach notice, and DPIAs, taking into account the nature of processing. [TO CONFIRM: help that is free, and help that is charged.]
- At the end of the service the Processor deletes or returns personal data as section 11 says, unless law requires storage.
- The Processor makes available information needed to show compliance, and allows audits under section 12. [TO CONFIRM.]
- The Processor tells the Customer if an instruction infringes the GDPR or other EU data-protection law.

Standard Contractual Clauses, if needed for a restricted transfer, are attached only as optional annex text. [TO CONFIRM: module, and whether SCCs are used.]

### Optional annex: Standard Contractual Clauses

**Optional. Not attached as signed clauses.**

If a restricted transfer needs Standard Contractual Clauses, the parties will attach the then-current European Commission clauses, with the Customer as data exporter and LUMINARA DIGITAL PTY LTD as data importer, unless counsel chooses a different module. [TO CONFIRM: clause version, module, dockets, and governing law of the clauses.]

The public privacy policy already says overseas transfers use the providers named there and their published transfer tools, such as Standard Contractual Clauses. That sentence is not itself a signed SCC set.

## Sign-off

This draft is unused until LUMINARA DIGITAL PTY LTD signs it after legal review.

Processor signature: ______________________ Date: __________

Customer signature: ______________________ Date: __________
