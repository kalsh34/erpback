# Vital CRM: design

A sales module inside the Vital ERP for a guard-service company. It replaces the empty "Sales & CRM" placeholder.

## Why it beats Odoo for this company

Odoo's CRM knows about deals. It does not know whether you have the guards to deliver one, what a guard costs you at
your sites, or that a client's posts are short-staffed two months before the agreement ends. This module does, because
it reads the same database as Operations, Payroll and Proforma.

| Odoo CRM | Vital CRM |
|---|---|
| You type the customers in | One click brings in the companies and open proformas already in the ERP |
| A probability learned from past deals | Win chance with every reason and its effect in points, on every deal |
| Quote, then ask Operations if it can be staffed | Staffing check on the deal: guards needed, free, promised to other deals, still to hire |
| Won deal, then retype it | Handoff creates the client company and site, converts the proforma and briefs Operations |
| Renewals are remembered by people | Renewal agent watches agreement end dates and staffing gaps |
| Duplicates found by email, phone and name | Also matches Amharic spellings that sound the same, phone formats and "PLC" / "S.C." endings |

## Data

`CrmAccount` (links to `ProformaCompany` and `Company`) → `CrmContact` (buying role, relationship) and `CrmDeal`
(guard posts needed, stage history, proformas, handoff) → `CrmActivity` (one timeline: calls, notes, visits, tasks,
messages, system events). `CrmPipeline` holds stages; `CrmAgentAction` is the queue and permanent record of everything
an agent or automation proposed or did; `CrmAutomation` holds rules; `CrmSettings` holds agent autonomy, targets,
custom fields and the web-lead key (stored hashed).

## Agents and control

Agents never touch the database directly. They can only propose one of a fixed list of actions, and each has a risk level.

| Risk | Actions | Can run by itself? |
|---|---|---|
| Low | create a task, write a draft message | Yes, if the agent is set to Automatic |
| Medium | assign an owner, link to an ERP record, open a renewal deal, move a stage | Yes, if set to Automatic |
| High | merge two accounts, create a proforma draft | Never. A person approves it, with their own permissions |

Every agent is Off, Suggest (default) or Automatic. No agent sends a message to a client: it writes a draft and a person sends it.
Dismissed suggestions stay away for 14 days.

Agents: Lead qualifier, Data steward, Follow-up, Deal risk, Quote, Renewal & growth. Meeting brief and message drafts run on request.

The agents are rules over real data, so they work without any AI provider. "AI writing" (Settings, off by default) lets
the configured provider improve drafts, briefs, note reading and the command bar. Phone numbers and emails are always
removed first, and known names are replaced in drafts and briefs. A name typed in a pasted note or a question can still be sent.

## Win chance

Starts from the stage's chance, corrected by how past deals from that stage really ended, then adjusted for: last contact, next step,
decision maker, number of contacts, champion or blocker, time in stage, close date, proforma state, competitor, and the
record of similar sources and industries. Forecast = sum of value × chance, with a range that holds about 8 times in 10.

## Permissions

`crm.read`, `crm.write`, `crm.manage`. System admins have all; the CEO reads; anyone else gets read + write through the
"Sales & CRM" module grant in Settings → Users. `crm.manage` (settings, merge, archive) is never part of the grant.
Quotes, companies and sites still need their own existing permissions. Guard pay in the margin check needs payroll read access.

## Not in this version (needs an outside account or a decision)

- Reading email and calendars automatically (Google or Microsoft sign-in)
- Call recording and transcripts (phone provider)
- Sending email, SMS or WhatsApp from the server. Drafts open in the user's own app instead
- Buying company data from outside sources
- Custom objects (custom fields are included), offline mobile app, forecast accuracy history
