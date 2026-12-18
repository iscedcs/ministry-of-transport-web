# TRACAS: Current State and Demo Script

Status as of 12 Dec 2026, branch `feat/merge-atma`. Everything below is built and in the code.

TRACAS is the Transport Company of Anambra State module inside the Ministry of Transport platform. It covers the company's fleet register, its drivers, QR stickers, Letters of Authority, driver ID cards, an embargo pool for vehicles found operating without being onboarded, fleet analytics, and public verification by QR.

---

## 1. What is working

### 1.1 Fleet register (`/tracas`, tab "Vehicles")
- Onboard a vehicle with the "Onboard Vehicle & Generate Authority" form.
- Required fields: registration number, ownership type (State Fleet / Private Owner / Franchise), enrolment status (Existing in Company / Joining Company (New)), particulars issue and expiry dates.
- The fleet number is generated from ownership: **FT###** for state fleet, **LV###** for private or franchise vehicles. It can also be typed in.
- Private and franchise vehicles also need the owner's name and phone number. Owner NIN / CAC number and address are optional.
- Other fields: category (Bus, Shuttle Bus, Minibus, Sienna/MPV, Coaster, Tricycle, Other), sub-category, seating capacity, make and model, engine number, chassis/VIN, insurance certificate and dates, assigned route.
- The Authority Reference is generated and is unique.
- Checks done when you save:
  - The plate is checked against **every register on the platform**, so the same vehicle can't be registered twice in different modules.
  - Plates in the **embargo pool** are blocked, and the form gives the reason.
  - A driver who already has a vehicle can't be given a second one.
  - The particulars expiry date must come after the issue date.
- The plate check runs as you type. A recent fix (`ebff468`) stops an old, late answer from flagging a plate that has since been corrected.
- Search runs across the whole register (plate, fleet number, driver) and the list is paged on the server. You can filter by enrolment status.
- Vehicle detail page `/tracas/[id]`: shows the full record. Enumerators and admins can edit it, and edits are checked for embargoes and duplicates too.
- Each vehicle can be assigned, reassigned or unassigned a driver ("Assign/Reassign Vehicle Driver").

### 1.2 Drivers (`/tracas`, tab "Drivers")
- Enrolment form ("Save Enumeration Data") covers passport photo, NIN, ASIN, contacts, address, state and LGA of origin, date of birth, gender, blood group, marital status, education, next of kin, emergency contact, guarantor, licence number and dates (licence expiry is required), and operator association.
- Licence numbers are unique. Each driver gets a security code.
- Driver detail page `/tracas/driver/[id]`: can be edited by the enumerator, Admin and System Admin. The Commissioner deliberately **can't** edit a driver, because they approve the documents that driver's details appear on.
- Driver status can be set to Active, Suspended, Revoked or Expired.

### 1.3 Sticker pool (`/tracas`, tab "Stickers")
- Bulk-add sticker URLs or codes to the pool ("Add to Pool").
- Bind a sticker to a vehicle, either by picking from the available stickers or by **scanning the QR with the camera** (the sticker QR scanner).
- Every bind and unbind is written to the platform-wide sticker ledger. That ledger also feeds the monthly sticker usage report.

### 1.4 Letter of Authority approval chain (`/tracas-approvals`)
**Enumerator onboards → VIO verifies → Ag. MD/CEO signs → Commissioner signs → ICT prints**
- VIO stage (Vehicle Inspection Officer / HOD VIS): verification only, no signature.
- The MD and the Commissioner each approve or decline. Their signatures appear on the letter only once they have signed.
- A declined letter goes back to the enumerator with the reason and the stage it was declined at. The enumerator can resubmit it.
- The letter's expiry follows the vehicle's particulars expiry date.
- The letter page is at `/tracas/[id]/letter`.
- The TRACAS MD lands on this page when they sign in. It also shows an MD overview:
  - fleet totals by ownership and enrolment
  - vehicles with no driver, and vehicles with no sticker
  - driver totals, assigned and unassigned
  - sticker stock
  - recent activity from the audit log

### 1.5 Driver ID card approval chain (`/id-card-approvals`)
- Same chain as the letters: VIO → MD → Commissioner → ICT, with decline and resubmit.
- ID card page: `/tracas/driver/[id]/id-card`.
- Both faces print on one sheet. The card shows the photo, the MD and Commissioner signatures, and a QR code for verification.
- The card **expires on 31 December of the year it was issued**. This is separate from the driver's own driving licence expiry.

### 1.6 Embargo pool (`/tracas-embargo`)
- For vehicles caught by the task force operating **without** being onboarded.
- Anyone who can see the fleet can place an embargo. They record the plate, the reason, where the vehicle was found, and an optional sanction.
- Plates are matched however they are written, so "GRS 4246 HG", "grs-4246-hg" and "GRS4246HG" count as the same vehicle.
- Placing an embargo is refused if the plate is already registered, or is already embargoed.
- Only the System Admin, Admin or TRACAS MD can lift an embargo, and they must give a lift note (for example, the penalty receipt reference).
- The full history of each plate is kept.
- An embargoed plate **cannot be onboarded** until its embargo is lifted.

### 1.7 Fleet breakdown dashboard (`/tracas/breakdown`)
- Vehicle counts for FT (state fleet) and LV (private), and for any other numbering.
- Vehicle-kind breakdown (Sienna/MPV, Shuttle, Bus, Minibus, Truck/pick-up, Other), with the FT/LV split for each kind.
- The kind is read from the messy vendor text, so spellings like "7 SEATER/ SIENNA" and "HIJET/TRUCK" are still classified. Values it can't classify are listed so a new rule can be added.
- Shows the number of active embargoes.

### 1.8 TRACAS staff (`/tracas-staff`)
- The MD or System Admin can create **TRACAS ICT officer** accounts, using name, email, phone, designation and a temporary password.
- Accounts can be activated or deactivated. The Commissioner can view the list.

### 1.9 ICT printing (`/ict-printing`)
- TRACAS ICT officers see a **TRACAS Printing Center** that shows only driver ID cards and Letters of Authority, and only once both signatures are on them.
- The main Ministry ICT officer sees TRACAS documents alongside every other queue.

### 1.10 Public verification (no login)
- `/v/tracas/[id]`: what a passenger sees when scanning a sticker. It shows the vehicle, driver, authority and validity, plus **"Share Ride Details for Safety"** (Web Share or WhatsApp).
  - Lookup accepts the record ID, authority reference, plate, fleet number, or sticker code/URL.
- `/verify/tracas` and `/verify/tracas/[id]`: verify a Letter of Authority.
- `/verify/tracas-driver/[id]`: verify a driver ID card, reached from the card's QR code.

### 1.11 Who can do what
| Role | TRACAS access |
|---|---|
| Enumerator | Onboard and edit vehicles and drivers, bind stickers, assign drivers, place embargoes |
| VIO / HOD VIS | First-stage verification of letters and ID cards |
| TRACAS MD (Ag. MD/CEO) | Signs letters and ID cards, overview dashboard, lifts embargoes, manages TRACAS ICT staff |
| Commissioner | Final signature on letters and ID cards, fleet view, staff list |
| ICT Officer (TRACAS) | Prints approved TRACAS documents only |
| Admin / System Admin | Full oversight. System Admin can act at any stage for support |
| PS, HODs, Field Inspector | Read-only fleet view, can place embargoes |

The sidebar shows a single "TRACAS" entry with a tab bar. Each role lands on the first tab it can use.

Every action is audit-logged, for example `TRACAS_VEHICLE_ONBOARDED`, approvals, declines, embargoes and sticker events.

---

## 2. Demo preparation

1. Create one account for each role: Enumerator, VIO, TRACAS MD, Commissioner, ICT Officer (TRACAS) and Admin. Use incognito or separate browser profiles so you don't have to keep signing in and out.
2. Load some data. `seed-tracas.ts` adds a sample driver and vehicle, and `seed-tracas-stickers.ts` fills the sticker pool. The breakdown page looks much better with the real imported fleet.
3. Have ready:
   - one physical or printed sticker QR
   - a passport photo for the driver
   - a phone for scanning the sticker
   - an unregistered plate to use for the embargo, for example `GRS 4246 HG`
4. Make sure `NEXT_PUBLIC_APP_URL` is set to the demo URL, because the QR codes and share links are built from it.

---

## 3. Demo script (about 25–30 minutes)

### Scene 1: The problem and the hub (2 min) · *sign in as Admin*
> "TRACAS runs a mixed fleet: state-owned vehicles and private franchise vehicles. Until now nobody had one register showing what's on the road, who's driving it, and whether it's authorised. Everything for TRACAS now sits in one hub."

- Open **TRACAS** in the sidebar and point out the tabs: Fleet & Transport, Embargo Pool, Letter Approvals, ID Card Approvals, TRACAS Staff.
- Open **Fleet breakdown** and show the FT vs LV split and the vehicle kinds.
> "This is the live picture of the fleet: state fleet against private, and what kinds of vehicle. The figures are worked out from the records themselves."

### Scene 2: Enrol a driver (3 min) · *Enumerator*
- Go to the Drivers tab, start a new driver, upload the passport photo, and fill in NIN, licence, next of kin and guarantor. Click **Save Enumeration Data**.
> "The enumerator collects everything we need to identify the driver and hold them accountable: NIN, licence, guarantor and next of kin."

### Scene 3: Onboard a vehicle (4 min) · *Enumerator*
- Go to the Vehicles tab and click **Onboard Vehicle**.
- Set ownership to **Private Owner** and point out that the owner fields become required and the fleet number is an **LV** number.
- Pick a category and enter capacity and the particulars dates. Assign the driver from Scene 2. Click **Onboard Vehicle & Generate Authority**.
- **Safeguard moment:** type the plate of a vehicle that's already registered and show it being rejected, because the platform checks across every register.
> "One vehicle, one record, across the whole Ministry."

### Scene 4: Bind the sticker (2 min) · *Enumerator*
- Open the vehicle, choose attach sticker, and **scan the QR with the camera**. Click **Save Binding**.
> "The sticker on the windscreen is now tied to this vehicle and this driver. Every sticker movement is recorded."

### Scene 5: Letter of Authority approval chain (5 min)
1. **VIO**: open **Letter Approvals**, find the vehicle, and verify it.
   > "The VIO confirms the vehicle is what we say it is. This is a check, not a signature."
2. **TRACAS MD**: point out that they land straight on their queue, and show the overview cards (vehicles with no driver, vehicles with no sticker, sticker stock, recent activity). **Approve** the letter.
3. Optional: decline a second vehicle with a reason, then show the enumerator seeing the reason and resubmitting.
4. **Commissioner**: give the **final approval**. Open the letter and show both signatures.
   > "Signatures only appear when each office has actually signed. A letter can't be printed before then."

### Scene 6: Driver ID card (3 min)
- Repeat the same chain quickly in **ID Card Approvals** (VIO → MD → Commissioner).
- Open the ID card and show the photo, signatures, QR code, and the **31 Dec** expiry.
> "Cards run on a calendar year, so every driver renews at the same time."

### Scene 7: Printing (2 min) · *ICT Officer (TRACAS)*
- Open the **TRACAS Printing Center** and point out that it only contains fully approved letters and ID cards. Print both faces of the card on one sheet.

### Scene 8: Passenger and enforcement verification (3 min) · *phone, no login*
- Scan the sticker on the phone. `/v/tracas/...` opens with the vehicle, the driver's photo, and the authority status.
- Tap **Share Ride Details for Safety** and send it on WhatsApp.
> "A passenger can check the vehicle before getting in and send the details to family. That's a real safety feature for the public."
- Scan the ID card QR to show driver verification.

### Scene 9: The embargo pool (3 min) · *Field Inspector or Enumerator, then MD*
- Open **Embargo Pool** and place an embargo on `GRS 4246 HG`, giving the reason, where it was found, and the sanction.
- As the Enumerator, try to onboard `grs-4246-hg`. It's **blocked** with the embargo reason, even though the plate is written differently.
- As the **MD**, lift the embargo with the penalty receipt reference. The onboarding now goes through.
> "Vehicles caught running unregistered can't just quietly join the register. They have to clear the sanction first, and there's a record of who lifted it and why."

### Scene 10: Control and accountability (2 min) · *MD*
- Open **TRACAS Staff** and create a TRACAS ICT officer account.
- Show the recent activity feed and mention that every action is audit-logged.
> "The MD controls their own team and can see everything that happens in their company."

### Close
> "One register for the fleet and drivers. Approvals go through the right offices in order. Documents can't be forged, because they're verified by QR. Embargoes are enforced. And the MD and the Commissioner have live figures."

---

## 4. Things to avoid during the demo
- Use an **unregistered** plate for the embargo scene. Placing an embargo on a registered plate is refused by design.
- Don't use the Commissioner to edit a driver. That is intentionally blocked.
- Drivers and vehicles that existed before the approval flow begin at the VIO stage, so the queues may already have items in them. Either clear them out first or present them as the backlog.
- The QR images on ID cards come from an external service (api.qrserver.com), so the demo machine needs internet access.
