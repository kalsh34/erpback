# Vital CRM: design

The sales module of the Vital ERP, for a guard-service company. It follows a client from the first call to the signed
agreement, the handover to Operations and the renewal, in the same database as Operations, Payroll and Proforma.

## What it knows that a general CRM does not

- Whether the guards for a deal exist: needed, free, promised to other deals, still to hire.
- What a guard costs at our own sites, compared with the price in the offer (only for people with the margin right).
- Whether a running client is short of guards, or its agreement is ending. Sites that have not started yet do not count as short.
- One click brings in the companies and open proformas the ERP already has. Nothing in those records changes.
- Duplicates are found by phone, TIN and name, also for Amharic spellings that sound the same.

## Pages

| Page | Address | What it does |
|---|---|---|
| Dashboard | `/crm/today` | What waits today, open value by stage, results of the period, suggestions |
| Clients & contacts | `/crm/clients`, `/crm/care` | Organizations, people, documents, complaints and feedback |
| Pipeline | `/crm/pipeline`, `/crm/deals/:id` | Board, list and timeline; one page for each deal |
| Follow-ups | `/crm/activities` | Tasks by late, today, coming and done |
| Site surveys | `/crm/surveys` | Visit, risks, recommended posts, approval |
| Proformas | `/marketing/proformas` | The ERP's existing proformas, extended |
| Tenders | `/crm/tenders` | Go or no-go, documents, deadline, approval, submission, result |
| Agreements | `/crm/contracts` | Terms, signature, changes, renewal |
| Email | `/crm/email` | Letters, campaigns, ready-made texts, groups, refusals |
| History | `/crm/history` | Every call, visit, meeting, message and email |
| Reports | `/crm/reports` | 14 reports and the charts |
| Settings | `/crm/settings` | 12 tabs |
| Handovers from Sales | `/crm/handovers` | For Operations, in the Operations menu |

## Data

`src/models/Crm.ts`: `CrmAccount` (linked to `ProformaCompany` and `Company`), `CrmContact`, `CrmDeal`, `CrmActivity` (one
timeline), `CrmPipeline`, `CrmAgentAction`, `CrmAutomation`, `CrmSettings`.

`src/models/CrmSales.ts`: `CrmSurvey`, `CrmTender`, `CrmContract`, `CrmIssue`, `CrmTemplate`, `CrmSegment`, `CrmCampaign`,
`CrmEmail`, `CrmOptOut`, `CrmView` (saved filters), `CrmReminder` (so that a notice is sent once).

Documents use the ERP's `FileAttachment` list. Their bytes are in MongoDB (GridFS bucket `crm_files`), not in the public
`uploads` folder. They survive a server restart and open only for a person who may open the record.

Unique indexes protect against double clicks: one live agreement for each deal, one successor for each agreement, one live
tender for each deal, one open renewal for each agreement or client, one email for each person in a campaign.

### Values

- Value of a deal = price a month × months + one-time price (Settings decides whether one-time prices count).
- When the length is unknown, the usual length from Settings is used and the deal says so.
- Open deals and win chances are always called estimates. "Signed agreements" adds up active agreements only.
- The ERP has no client invoices or payments. Money received is therefore shown as "not recorded", never guessed.
- Dates in filters are whole local days. Days left are counted from today's date, the same way on every page.

## Rules that the server enforces

- A deal has one owner. Another seller cannot change it without `crm.assign`.
- Stages can ask for facts before a deal enters them. Tender stages are only for tender deals. Deals on hold are not in the forecast.
- **Won** needs a client we may do business with, a price, an accepted proforma or a won tender, and a known length (Settings can
  also ask for a signed agreement). A person with `crm.assign` can allow an exception with a written reason, which is kept.
- **Lost** needs a reason. Reopening needs a reason and puts the client's status back. A deal accepted by Operations cannot be reopened.
- A draft proforma follows the deal and the deal follows its draft. An issued proforma never changes; a new version replaces it.
- A bid is submitted only after approval, with the required documents, before the deadline. An approver can allow an exception
  with a written reason.
- With the ERP's two-person rule on, nobody approves an agreement, a bid or a campaign they prepared. A change to a signed agreement
  is kept with the old terms.
- A renewal makes a linked new agreement. The old one stays as it was.

## Handover to Operations

1. Sales sends the package (`crm.handoff`): sites, guards, dates, requirements, contacts. Prices are not included.
2. Operations accepts it, or sends it back with a reason (`crm.handover`). It can correct the sites first.
3. Accepting uses the existing company and sites, or creates the missing ones, and moves the end date of a renewed agreement.
   One person at a time can accept. A run that stopped halfway continues without making a second site.
4. Operations finishes the handover when the service runs.

No guard is assigned and no payroll record is changed by any of these steps.

## Email

Nothing can be sent until a provider is set on the server (`CRM_MAIL_*` in `.env.example`): `smtp`, `brevo` or `resend`.
The website is told only whether sending works and which setting is missing, never a key.

- A letter counts as sent only when the provider accepted it. "Delivered" and "bounced" come only from the provider's signed report.
  An email written down by hand is marked so.
- Campaigns: draft → approval → sending in small groups with a daily limit. They can be paused, continued and cancelled.
- Campaigns also need `CRM_MAIL_BULK=true`, so an ordinary mailbox is not used for them by accident.
- People who refused, "do not contact" clients, wrong addresses and doubles are left out each time, also at the moment of sending.
  Every campaign letter has an unsubscribe link (`CRM_PUBLIC_URL`).
- If the server stopped while a letter was being sent, that letter is marked "not sure" and is not sent again by itself.

## Agents and control

Agents are rules over real data; they need no AI provider. They can only propose actions from a fixed list.

| Risk | Actions | Can it run by itself? |
|---|---|---|
| Low | create a task, write a draft message | Yes, when the agent is set to Automatic |
| Medium | assign an owner, link to an ERP record, open a renewal, move a stage | Yes, when set to Automatic |
| High | merge two clients, create a proforma draft | Never. A person approves it with their own rights |

Every agent is Off, Suggest (the default) or Automatic. No agent sends a message, approves, signs, submits or closes anything.
"AI writing" (off by default) lets the configured provider improve drafts; phone numbers and emails are removed first.

## Access rights

All rights are given one by one in Organization → account access, and the server checks each one.

`crm.read` own deals · `crm.team` everybody's deals · `crm.margin` costs · `crm.confidential` private complaints and site
security details · `crm.write` · `crm.deal` · `crm.close` · `crm.assign` · `crm.archive` · `crm.survey` / `crm.survey.approve` ·
`crm.tender` / `crm.tender.approve` · `crm.contract.read` / `crm.contract` / `crm.contract.approve` · `crm.email` ·
`crm.campaign` / `crm.campaign.approve` · `crm.report` · `crm.export` · `crm.handoff` (Sales) / `crm.handover` (Operations) ·
`crm.agent` · `crm.settings`.

Older grants keep working: `crm.read` and `crm.write` also give the rights that used to be part of them. Three rights are never
part of an older grant: costs and margins, confidential records, and the approvals of tenders, agreements and campaigns.

## Going live

- No migration script. New fields have defaults, new collections and indexes are made at the first start, old records stay valid.
- `nodemailer` is a new server package. The server installs it during the normal deploy.
- Deploy the server first, then the website.
- Reminders run inside the server. On a sleeping free server they run after it wakes up.

## Tests

`tests/crmModule`, `crmSales`, `crmTendersMail` and `crmContracts` (`*.check.ts`) use their own throwaway database, given by
`CRM_CHECK_MONGO`. Mail is sent to a stand-in inside the test, never to a real address.

## Not included

- Client invoices and payments (the ERP has no such module).
- Reading a mailbox, so answers from clients are written down by hand. This needs Google or Microsoft sign-in.
- Sending SMS or WhatsApp, and recording calls.
- A picker for Operations sites on the agreement form. The sites are filled in by the accepted handover and by the renewal.
