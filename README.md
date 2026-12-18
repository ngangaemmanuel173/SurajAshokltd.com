# Suraj Ashok Transport Hub

Fleet and operations management for **Suraj Ashok Limited** and its four sub-accounts
(**MCL, CSL, PN Mashru, Tarmal**). One login page, five account types, one database.

It covers trips, fuel, driver allowances, tallies, drivers, trucks, containers, compliance expiry
tracking, spare parts, tyres, and cost / profit reports per truck, with Excel import, Excel templates
and PDF reports.

> **New here?** Read [`docs/SETUP.md`](docs/SETUP.md) first. It takes you from nothing to a working,
> deployed system. Before giving the system to staff, read **"Before go-live"** below.

---

## Who sees what

Everyone signs in on the same page (`/`). After login they land in the area their account type allows.

| Account type (as shown on sign-up) | Database value | Works in | Can see |
|---|---|---|---|
| **Corporate Admin** (only one person) | `corporate_admin` | All sub-accounts + master | Everything, including Overview, Users and Cost Reports |
| **Manager** | `manager` | All four sub-accounts | All sub-account pages, Reports, Reports & Costs. No Overview, no Users page |
| **Operations** | `employee` | **One** sub-account | Dashboard, Trips, Fuel, Driver Allowances, Tallies, Drivers, Trucks, Containers, Compliance (CSL also gets Uganda Trips). No spares, no reports |
| **Spares** | `spares_clerk` | All four sub-accounts | The four Spares pages + Tyres |
| **Sales & Reports** | `reports_clerk` | All four sub-accounts | Reports & Costs, Uganda Trips; can edit Spares and Tyres |

Sub-account web addresses (the app sends people to the right one automatically):
`/admin` (master), `/mcl`, `/csl`, `/tarmal`, `/pn_mashru`.

## Tech stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS
- **Backend:** [Supabase](https://supabase.com) (Postgres database, login, file storage). There is no separate server to run.
- **Hosting:** Vercel. Any static host works; routing files for Vercel and Netlify are included.
- Excel import/export with `xlsx`, charts with `recharts`. PDF reports use jsPDF, which the browser
  downloads from `cdnjs.cloudflare.com` when someone presses export (so PDF export needs internet access).

## Quick start (developer)

You need Node.js 18 or newer and a Supabase project (the setup guide shows how to create one).

```bash
npm install
cp .env.example .env        # then paste your Supabase URL and anon key into .env
npm run dev                 # opens on http://localhost:5173
```

| Command | What it does |
|---|---|
| `npm run dev` | Start the local development server |
| `npm run build` | Production build into `dist/` |
| `npm run typecheck` | TypeScript check. **Run this before every deploy.** It currently passes with 0 errors |
| `npm run lint` | ESLint. Currently reports many `no-explicit-any` style findings; they do not block the build |
| `npm run preview` | Serve the production build locally |

## Before go-live (read this)

1. **Close public sign-up as soon as your real accounts exist.** While sign-up is open, *anyone who finds the
   website address can create a Manager account*, because the person picks their own account type on the form.
   Close it from **Users → Close sign-up**, or run `SELECT public.set_signup_open(false);` in the Supabase SQL editor.
2. **A brand-new database cannot be built from the migrations alone.** Thirteen tables/views and four functions used
   by live pages were created directly in the original Supabase project and are not in `supabase/migrations/`.
   The live database is fine; this only matters if you ever rebuild or copy it. See
   [`docs/DATABASE.md`](docs/DATABASE.md) for the list and the fix (export a baseline).
3. **Several older tables let every signed-in user read and write at database level.** Separation between
   sub-accounts is enforced in the app, not by the database. Uploaded documents sit in a public storage bucket
   (anyone with a file's link can open it). Details and recommended fixes are in [`docs/DATABASE.md`](docs/DATABASE.md).
4. The **Corporate Admin** is a single seat. Make sure the right person (the client) takes it, using a mailbox they control.

## Project layout

```
src/
  App.tsx                 Routing: decides which page to show for each account type and portal
  main.tsx                App entry point
  types.ts                Shared TypeScript types (Driver, Trip, Profile, ...)
  pages/                  One file per screen (Dashboard, SubAccountTrips, DailyFuel, CostReportsPage, ...)
  components/             Shared pieces: WorkspaceShell (sidebar and top bar), Modal, PageHeader, import modals, filters
  lib/
    portals.ts            Sub-accounts, colours, and WHICH MENU TABS EACH ROLE GETS
    auth.tsx              Login, sign-up, profile loading
    supabase.ts           Database client + automatic sub-account filtering
    templates.ts          Excel template definitions (the "Download Template" button)
    *Import.ts, merge*    Excel import and duplicate-merging logic
    report-pdf.ts         PDF report builder
    vat.ts                Tax rates
supabase/migrations/      Database changes, applied in file-name order
docs/                     SETUP.md (start here), DATABASE.md
CHANGELOG.md              History of changes
```

### Where do I change...?

| I want to... | Edit |
|---|---|
| Add or remove a menu item for a role | `getTabsForPortal()` in `src/lib/portals.ts`, then add the matching `case` in `src/App.tsx` |
| Add a new sub-account | `PORTALS` and the `SubAccount` type in `src/lib/portals.ts`, the sign-up choices in `src/pages/AuthPage.tsx`, and the allowed list inside `handle_new_user()` in the database (new migration) |
| Change a sub-account's colour | `PORTALS` in `src/lib/portals.ts` |
| Change an Excel template's columns | `src/lib/templates.ts` and the matching import file in `src/lib/` |
| Change the VAT / tax rates | `src/lib/vat.ts` (revenue uses 116%; MCL trips add 16%) |
| Change a database table | Add a **new** migration file. Never edit a migration that has already been applied |

## Rules for whoever maintains this

- Keep `npm run typecheck` at zero errors. It is the safety net.
- Do **not** rename or edit existing files in `supabase/migrations/`; Supabase tracks them by name. Add new ones.
- Never put the Supabase `service_role` key in this project. Only the public `anon` key belongs in `.env`.
- What changed and why is recorded in [`CHANGELOG.md`](CHANGELOG.md). Add a line there with every release.
